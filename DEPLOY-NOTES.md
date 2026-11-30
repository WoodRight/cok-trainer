# Деплой портала ЦОК

Сейчас: Render (web, https://cok-trainer-7q9t.onrender.com) + Neon (БД, проект `cok-trainer`, aws-eu-central-1).
Из части сетей РФ Render не открывается, поэтому подготовлен переезд на российский хостинг.

## Вариант 1 (рекомендуемый): Amvera Cloud — без администрирования сервера
Что нужно: приложение по Dockerfile (файл `amvera.yml` уже в репо, порт 3000) + управляемый PostgreSQL.
Цена: приложение «Начальный» 290 ₽/мес + PostgreSQL «Начальный» 290 ₽/мес + диск БД 18 ₽/ГБ ≈ 600 ₽/мес.
Тариф «Пробный» (100 МБ ОЗУ) для Node.js мал — берём «Начальный». Без засыпания, бесплатный домен *.amvera.io с HTTPS.

1. Amvera → «Создать» → PostgreSQL: регион Москва, версия 17, тариф «Начальный», диск 1 ГБ,
   база `cok`, пользователь `cok`, пароль — длинный случайный. Во вкладке «Домены» базы виден внутренний домен
   вида `amvera-<логин>-cnpg-<имя>-rw` (внутренний адрес без TLS — это нормально, сеть изолирована).
2. «Создать» → Приложение: тот же регион, источник — GitHub `WoodRight/cok-trainer` (ветка main), тариф «Начальный».
3. «Переменные» приложения:
   - `DATABASE_URL` = `postgresql://cok:<пароль>@<внутренний-домен>:5432/cok?sslmode=disable` (как секрет);
   - `ADMIN_PASSWORD` = пароль admin (как секрет).
4. «Домены» приложения → добавить бесплатный домен Amvera (HTTPS включится сам).
5. Перенос данных (см. ниже) — через внешний домен базы (вкладка «Домены» базы → добавить домен типа POSTGRES),
   после переноса этот внешний домен можно удалить.

## Вариант 2: любой VPS в РФ (Docker) — дешевле, но сервер нужно обслуживать
Нужен VPS с Ubuntu 22.04/24.04, от 1 ГБ ОЗУ, публичный IPv4, открытые порты 80 и 443.
```
# на сервере (root):
curl -fsSL https://get.docker.com | sh
git clone https://github.com/WoodRight/cok-trainer.git && cd cok-trainer   # репо приватное: нужен deploy key или токен
cp .env.example .env && nano .env      # DOMAIN=<IP через дефисы>.sslip.io, пароли
docker compose up -d --build
```
Caddy сам получит сертификат Let's Encrypt для DOMAIN. Бесплатное имя без покупки домена: `203-0-113-10.sslip.io`
(подставить IP сервера через дефисы). Свой домен — A-запись на IP и DOMAIN=домен.
Бэкап базы: `docker compose exec db pg_dump -U cok cok | gzip > backups/cok-$(date +%F).sql.gz` (можно в cron).

## Перенос данных из Neon
Скрипты: `scripts/export-data.js`, `scripts/import-data.js` (переносят users, docs, files, settings, sessions;
`settings` содержит ключ шифрования копий паролей учеников — переносить обязательно).
```
# 1) выгрузка (с машины, откуда доступен Neon; с коробки прямой TCP к Neon не проходит — через WebSocket):
npm i --no-save @neondatabase/serverless ws
PG_DRIVER=neon-ws SRC_DATABASE_URL='<строка Neon>' node scripts/export-data.js dump.json
# 2) новая база: один раз запустить приложение (создаст схему), затем импорт (заменяет все данные в целевой базе):
DATABASE_URL='<строка новой базы>' node scripts/import-data.js dump.json
#    на VPS: docker compose cp dump.json app:/tmp/dump.json && docker compose exec app node scripts/import-data.js /tmp/dump.json
# 3) перезапустить приложение (оно перечитает ключ шифрования), проверить вход admin.
```
Перед финальным переносом предупредить учеников: прогресс, сделанный на старом адресе после выгрузки, не перенесётся.

## Render / Neon (старое)
- Render: web service `cok-trainer-7q9t` из `render.yaml` (Blueprint exs-dc6gam7f3r2c73a0mr40), DATABASE_URL и ADMIN_PASSWORD заданы вручную.
- Render-база `cok-trainer-db` не используется (удалять или нет — решает владелец).
- Смена пароля admin в любом варианте: поменять `ADMIN_PASSWORD` и перезапустить приложение.
