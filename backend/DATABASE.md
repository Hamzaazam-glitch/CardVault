# DATABASE.md (Supabase / Postgres)

## Table: records
| Column        | Type      | Notes                          |
|---------------|-----------|---------------------------------|
| id            | uuid PK   |                                  |
| company_name  | text      | nullable                        |
| email         | text      | nullable                        |
| phone         | text      | nullable                        |
| website       | text      | nullable                        |
| source_type   | text      | card / paper / panaflex         |
| raw_image_url | text      | Supabase storage link           |
| confidence    | jsonb     | per-field confidence scores     |
| reviewed      | boolean   | default false                   |
| created_at    | timestamp | default now()                   |
