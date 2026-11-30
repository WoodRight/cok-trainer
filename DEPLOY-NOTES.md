# Деплой

- База: Neon, проект `cok-trainer` (id blue-bird-05781125), регион aws-eu-central-1 (Франкфурт), PostgreSQL 17.
  Схема и начальные данные (600 вопросов) создаются сервером автоматически при первом запуске (`initDb` в server.js).
- Веб: Render, бесплатный web service `cok-trainer-7q9t` из `render.yaml` (Blueprint exs-dc6gam7f3r2c73a0mr40), https://cok-trainer-7q9t.onrender.com
- Render-база `cok-trainer-db` больше не используется (удалять или нет — решает владелец).

## Шаги
1. Render должен иметь доступ к приватному репо: GitHub → https://github.com/settings/installations → Render → Configure →
   Repository access → добавить WoodRight/cok-trainer → Save.
2. Render: создать Blueprint из https://github.com/WoodRight/cok-trainer (ветка main, файл render.yaml)
   и при подтверждении задать переменные:
   - `DATABASE_URL` — pooled-строка Neon (sslmode=require);
   - `ADMIN_PASSWORD` — пароль пользователя admin.
3. После деплоя открыть https://<имя>.onrender.com и войти как admin.

Смена пароля admin: поменять `ADMIN_PASSWORD` в Render → Environment и перезапустить сервис.
