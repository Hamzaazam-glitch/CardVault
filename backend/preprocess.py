import cv2
import numpy as np
from pathlib import Path
from typing import Union, Tuple

def get_skew_angle(gray: np.ndarray) -> float:
    """
    Computes the skew angle of text in a grayscale image using minAreaRect on foreground contours.
    """
    # Threshold image (invert so text is white)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    thresh = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]

    # Dilate text lines horizontally to group characters into line blocks
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 3))
    dilated = cv2.dilate(thresh, kernel, iterations=1)

    # Find coordinates of all foreground pixels
    pts = np.column_stack(np.where(dilated > 0))
    if len(pts) < 50:
        return 0.0

    # minAreaRect returns (center(x, y), (width, height), angle_of_rotation)
    rect = cv2.minAreaRect(pts)
    angle = rect[-1]

    # In OpenCV 4.5+, angle is in range [-90, 0)
    if angle < -45:
        angle = -(90 + angle)
    else:
        angle = -angle

    # Avoid rotating if the detected angle is negligible or too extreme (noise)
    if abs(angle) < 0.3 or abs(angle) > 40.0:
        return 0.0

    return angle

def deskew(image: np.ndarray) -> Tuple[np.ndarray, float]:
    """
    Deskews the image by rotating around the center based on estimated text angle.
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    angle = get_skew_angle(gray)

    if abs(angle) < 0.3:
        return image, 0.0

    h, w = image.shape[:2]
    center = (w // 2, h // 2)
    m = cv2.getRotationMatrix2D(center, angle, 1.0)
    rotated = cv2.warpAffine(
        image,
        m,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE
    )
    return rotated, angle

def mitigate_glare_and_denoise(image: np.ndarray) -> np.ndarray:
    """
    Mitigates specular reflection/glare and uneven lighting using LAB CLAHE,
    followed by edge-preserving bilateral denoising.
    """
    if len(image.shape) == 2:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)

    # 1. Convert to LAB color space for luminance-specific contrast adjustment
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
    l_channel, a_channel, b_channel = cv2.split(lab)

    # 2. Contrast Limited Adaptive Histogram Equalization on L-channel
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    cl = clahe.apply(l_channel)

    merged_lab = cv2.merge((cl, a_channel, b_channel))
    balanced_bgr = cv2.cvtColor(merged_lab, cv2.COLOR_LAB2BGR)

    # 3. Bilateral filter: smooths background noise and glare artifacts while preserving sharp text edges
    denoised = cv2.bilateralFilter(balanced_bgr, d=5, sigmaColor=30, sigmaSpace=30)
    return denoised

def cap_max_dimension(image: np.ndarray, max_dim: int = 1600) -> Tuple[np.ndarray, float]:
    """Downscales image so its longest side never exceeds max_dim (never upscales)."""
    h, w = image.shape[:2]
    curr_max = max(h, w)
    if curr_max <= max_dim:
        return image, 1.0
    scale = max_dim / curr_max
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    return cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA), scale


def rotate_image(image: np.ndarray, angle_deg: int) -> np.ndarray:
    """Rotates an image by 90 or 270 degrees clockwise in memory."""
    if angle_deg == 90:
        return cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
    if angle_deg == 270:
        return cv2.rotate(image, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return image


def resize_optimal(image: np.ndarray, target_min_dim: int = 1200, max_dim: int = 1600) -> Tuple[np.ndarray, float]:
    """
    Resizes image to an optimal DPI/resolution range for OCR:
    - Upscales low-res cards (without exceeding max_dim).
    - Caps overly large images at max_dim to avoid CPU stalls and memory spikes.
    """
    h, w = image.shape[:2]
    min_dim = min(h, w)
    curr_max = max(h, w)

    scale = 1.0
    if curr_max > max_dim:
        scale = max_dim / curr_max
    elif min_dim < target_min_dim:
        scale = min(target_min_dim / min_dim, max_dim / curr_max)

    if abs(scale - 1.0) > 0.05:
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        interp = cv2.INTER_CUBIC if scale > 1.0 else cv2.INTER_AREA
        resized = cv2.resize(image, (new_w, new_h), interpolation=interp)
        return resized, scale

    return image, 1.0

def preprocess_image(input_img: Union[str, Path, np.ndarray]) -> Tuple[np.ndarray, dict]:
    """
    Main Phase 2 Preprocessing Pipeline:
    1. Load image (if file path given)
    2. Deskew correction
    3. Glare mitigation & edge-preserving denoising
    4. Optimal resize scaling
    Returns (preprocessed_image_ndarray, metadata_dict)
    """
    if isinstance(input_img, (str, Path)):
        img = cv2.imread(str(input_img))
        if img is None:
            raise FileNotFoundError(f"Cannot load image: {input_img}")
    else:
        img = input_img.copy()

    meta = {}
    orig_h, orig_w = img.shape[:2]
    meta["original_size"] = (orig_w, orig_h)

    # Step 1: Deskew
    deskewed, skew_angle = deskew(img)
    meta["skew_angle_deg"] = round(skew_angle, 2)

    # Step 2: Glare & Denoising
    enhanced = mitigate_glare_and_denoise(deskewed)

    # Step 3: Resize for optimal character definition
    final_img, scale_factor = resize_optimal(enhanced)
    final_img = np.ascontiguousarray(final_img, dtype=np.uint8)
    meta["scale_factor"] = round(scale_factor, 2)
    meta["final_size"] = (final_img.shape[1], final_img.shape[0])

    return final_img, meta
