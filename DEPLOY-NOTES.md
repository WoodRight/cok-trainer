# Деплой портала ЦОК

## Сейчас (основной): VPS Beget 155.212.134.65 — https://exam.nokufa.ru
Ubuntu 24.04, Docker (официальный репо), каталог `/opt/cok-trainer`: docker-compose (postgres 17 + app + Caddy),
`restart: unless-stopped`, Docker включён в автозапуск. ufw: открыты 22/80/443; fail2ban (sshd).
Секреты — только в `/opt/cok-trainer/.env` (chmod 600): DOMAIN, POSTGRES_PASSWORD, ADMIN_PASSWORD,
SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM (ящик info@nokufa.ru на Beget, порт 465 SSL;
если 465 с VPS недоступен — SMTP_PORT=2525, приложение само пробует STARTTLS на 2525).
После смены SMTP-переменных пересоздайте контейнер приложения: `docker compose up -d --build`.
Необязательная `SERVER_IP=<IP>` временно открывает сайт по http://<IP> (если домен недоступен); без неё http по IP перенаправляется на https://DOMAIN.
После правки `deploy/Caddyfile` или .env: `docker compose up -d caddy && docker compose restart caddy` (файл смонтирован, `caddy reload` может видеть старую версию).
Сертификат Let's Encrypt Caddy получает и продлевает сам, как только A-запись домена указывает на сервер.

### Обновление кода
Репозиторий приватный, на сервере нет git-доступа — код копируется с рабочей машины:
```
rsync -az --delete --exclude node_modules --exclude .git --exclude .env --exclude backups ./ root@155.212.134.65:/opt/cok-trainer/
ssh root@155.212.134.65 'cd /opt/cok-trainer && docker compose up -d --build && docker image prune -f'
```
(если на сервере настроен git-клон с deploy key: `git pull && docker compose up -d --build`)

### Бэкапы
`/etc/cron.d/cok-backup` — каждый день в 21:30 UTC (02:30 Екатеринбург) `deploy/backup.sh`:
`backups/cok-ГГГГ-ММ-ДД.sql.gz`, хранятся 7 последних. Лог: `/var/log/cok-backup.log`.
Скачать себе: `scp root@155.212.134.65:/opt/cok-trainer/backups/cok-*.sql.gz .`

Восстановление из бэкапа (заменяет текущие данные):
```
cd /opt/cok-trainer
docker compose stop app
docker compose exec -T db psql -U cok -d postgres -c "DROP DATABASE cok WITH (FORCE)" -c "CREATE DATABASE cok OWNER cok"
gunzip -c backups/cok-2026-11-30.sql.gz | docker compose exec -T db psql -U cok -d cok
docker compose start app
```

### Логи и статус
`docker compose ps`, `docker compose logs app --tail 50`, `docker compose logs caddy --tail 50`.

## Другие варианты (справочно)

## Вариант 1: Amvera Cloud — без администрирования сервера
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

## Бесплатные варианты (без оплаты хостинга), база остаётся в Neon

Проверено 30.11.2026 с российской ноды check-host (Санкт-Петербург): *.onrender.com и render.com — обрыв соединения (Broken pipe), из Казахстана открываются; Neon (TCP 5432) — доступен; Yandex Cloud — доступен.

### A. Yandex Cloud Serverless Containers (free tier: 1 млн вызовов, 10 ГБ×ч RAM, 5 vCPU×ч в месяц)
Образ — тот же Dockerfile, порт приложение берёт из переменной PORT (её задаёт Yandex).
1. Платёжный аккаунт физлица с банковской картой РФ (дают стартовый грант на 60 дней).
2. Создать реестр Container Registry, собрать и загрузить образ:
   yc container registry create --name cok
   yc container registry configure-docker
   docker build -t cr.yandex/<ID_реестра>/cok-trainer:1 . && docker push cr.yandex/<ID_реестра>/cok-trainer:1
3. Создать контейнер и ревизию (0.5–1 vCPU, 512 МБ, concurrency 4–8, таймаут 30 с), переменные:
   DATABASE_URL (строка Neon), ADMIN_PASSWORD, APP_SECRET не нужен (ключ хранится в базе).
   yc serverless container create --name cok-trainer
   yc serverless container revision deploy --container-name cok-trainer --image cr.yandex/<ID>/cok-trainer:1 \
     --cores 1 --core-fraction 100 --memory 512MB --concurrency 8 --execution-timeout 30s \
     --environment DATABASE_URL='...',ADMIN_PASSWORD='...'
   yc serverless container allow-unauthenticated-invoke --name cok-trainer
4. Адрес сайта: https://<id>.containers.yandexcloud.net/ (из вывода `yc serverless container get`).
Ограничения: запрос/ответ не больше 3,5 МБ (файлы материалов больше ~3 МБ не загрузятся), первый заход после простоя — холодный старт пару секунд.

### B. Компьютер в Уфе + бесплатный туннель tuna.am (адрес вида <имя>.ru.tuna.am)
На компьютере: Node.js 22, затем в папке проекта
   npm ci --omit=dev
   set DATABASE_URL=...   (строка Neon)   и   set ADMIN_PASSWORD=...
   node server.js
В другом окне: tuna login (один раз), затем  tuna http 3000 --subdomain=<ваш бесплатный поддомен>
Компьютер должен быть включён; данные лежат в Neon, поэтому при выключении ПК ничего не теряется.

## Render / Neon (старое) — отключено 30.11.2026
- Neon-проект `cok-trainer` удалён 30.11.2026 (финальная выгрузка совпала с данными, перенесёнными на VPS).
- Render: web service `cok-trainer-7q9t` и база `cok-trainer-db` подлежат удалению в Render Dashboard
  (Settings → Delete). После удаления Neon старый сайт без базы не работает.
- `render.yaml`, `amvera.yml` и раздел про бесплатные варианты оставлены справочно.
