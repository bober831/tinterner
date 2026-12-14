# ECHO NETMETER (tinterner)

Интернетонометр: измеряет Download, Upload, Ping и Jitter до сервера.

- Без зависимостей, Node.js 20+
- Запуск: `npm start` (порт берётся из переменной `PORT`, по умолчанию 3000)
- Проверка живости: `GET /health`
- Деплой: Railway, настройки запуска и healthcheck лежат в `railway.json`
