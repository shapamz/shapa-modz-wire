# SHAPA WIRE

Панель подписок Happ VPN для Free Fire на Android и iPhone. Docker образ запускает сайт и Xray VLESS поверх WebSocket на одном HTTPS домене.

## VPS с Docker

На VPS установите Docker Compose, откройте TCP 80 и 443 и направьте DNS A запись домена на его публичный IPv4. Затем:

```bash
git clone -b shapa-wire https://github.com/shapamz/shapa-modz-wire.git
cd shapa-modz-wire
chmod +x setup-vps.sh
./setup-vps.sh vpn.example.com
```

`setup-vps.sh` генерирует `.env` с ключом администратора и UUID VPN, затем запускает сайт, Xray и Caddy. Ключ для входа хранится только на VPS в `.env`. Данные панели и HTTPS сертификаты сохраняются в Docker volumes. В качестве домена можно использовать `<IPv4>.sslip.io`, если DNS указывает на VPS.

## Render

`render.yaml` создаёт бесплатный Web Service и подключает PostgreSQL. Переменные `ADMIN_KEY` и `VPN_UUID` задаются как секреты при развёртывании. Сайт отвечает на `PORT`, проверка готовности: `/api/health`.

Бесплатный Web Service засыпает после 15 минут без входящего трафика. Бесплатный PostgreSQL истекает через 30 дней; для дальнейшей работы данные нужно перенести или обновить план базы.

## Локальный запуск

```bash
npm ci
npm start
npm test
```

Без `VPN_UUID` сайт управляет добавленными вручную ссылками VPN серверов. С `VPN_UUID` он запускает Xray из Docker образа и создаёт профили Android и iPhone. Для хранения данных между перезапусками задайте `DATABASE_URL` PostgreSQL. Данные доступа не хранятся в репозитории.
