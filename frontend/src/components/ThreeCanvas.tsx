import React from "react";

/**
 * Calm Obsidian Vault ambient depth layer (pure CSS gradients, zero WebGL/JS loop).
 */
export default function ThreeCanvas() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0 studio-backdrop overflow-hidden"
    >
      <div
        className="absolute -top-40 -left-32 w-[560px] h-[560px] rounded-full opacity-70 blur-[110px]"
        style={{ background: "var(--vault-orb-gold)" }}
      />
      <div
        className="absolute top-[18%] -right-40 w-[520px] h-[520px] rounded-full opacity-75 blur-[120px]"
        style={{ background: "var(--vault-orb-emerald)" }}
      />
      <div
        className="absolute -bottom-48 left-[32%] w-[620px] h-[420px] rounded-full opacity-60 blur-[120px]"
        style={{ background: "var(--vault-orb-slate)" }}
      />
    </div>
  );
}
