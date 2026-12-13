# Провайдеры TVSMART

Провайдер — модуль, который умеет искать фильм и отдавать воспроизводимые потоки.
TVSMART Online не содержит пиратских балансеров. Активны только проверенные источники:

| id | Имя | Статус | Что делает |
|---|---|---|---|
| `demo` | Демо (открытые фильмы) | активен | Caminandes MP4, Mux HLS, Elephants Dream |
| `open` | Открытый каталог | активен | 9 фильмов Creative Commons, обновление с Pages |
| `direct` | Прямая ссылка | активен | один HTTPS-адрес пользователя |
| `lampac` | Lampac (свой сервер) | **выключен** | только проверка доступности сервера |
| `partner-template` | Партнёр (шаблон) | **выключен** | заготовка, данных не возвращает |

## Единый интерфейс

```js
{
  id: 'open',
  name: 'Открытый каталог',
  description: '...',
  kind: 'open',
  enabled: true,
  status: 'ready',            // ready | requires | unverified

  init(),                     // Promise<boolean>
  search(query),              // Promise<Item[]>
  getSeasons(item),           // Promise<Season[]>
  getEpisodes(item, season),  // Promise<Episode[]>
  getVoices(item),            // Promise<Voice[]>
  getStreams(item, options),  // Promise<Stream[]>
  resolveStream(stream),      // Promise<Stream>
  healthCheck(),              // Promise<{ok, status, detail, ms}>
  destroy()                   // Promise<boolean>
}
```

### Запрос поиска

```js
{
  title: 'Sintel',
  original_title: 'Sintel',
  name: '',
  year: '2010',
  imdb_id: '',
  kinopoisk_id: ''
}
```

### Нормализованный фильм

```js
{
  id: 'open-sintel-2k',
  provider: 'open',
  providerName: 'Открытый каталог',
  title: 'Sintel',
  original_title: 'Sintel',
  year: 2010,
  type: 'movie',              // movie | serial
  runtime: 888,               // секунды или 0
  author: 'Blender Foundation',
  license: 'CC BY 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
  sourceUrl: 'https://archive.org/details/Sintel',
  poster: 'https://archive.org/services/img/Sintel',
  description: '...',
  genres: ['Анимация'],
  streams: [ /* нормализованные потоки */ ]
}
```

### Нормализованный поток

```js
{
  id: 'open-sintel-2k-mp4',
  provider: 'open',
  providerName: 'Открытый каталог',
  itemId: 'open-sintel-2k',
  url: 'https://archive.org/download/Sintel/sintel-2048-stereo_512kb.mp4',
  type: 'mp4',                // mp4 | hls | dash
  quality: '240p',
  voice: 'Оригинал',
  voiceLang: 'en',
  original: true,
  ads: false,
  https: true,
  probeMs: 805,
  note: 'archive.org, 512 кбит/с',
  title: 'Sintel',
  poster: '...'
}
```

Правила:

- только `https://`;
- `url` проверяется реальным запросом (ranged GET), не только HEAD;
- если CORS скрывает проверку, поток не помечается «сломанным» — пишется
  «не проверено (CORS)»;
- никаких выдуманных названий, рейтингов, отзывов и счётчиков.

## Рейтинг

Итоговая оценка потока — взвешенная сумма:

| Компонент | Вес |
|---|---|
| Успех воспроизведения | 30% |
| Скорость ответа | 20% |
| Совпадение озвучки | 20% |
| Качество | 15% |
| Отсутствие рекламы | 10% |
| Прошлый выбор | 5% |

Реализация: `src/online/core/rank.js`. Функция `explain(stream)` возвращает расшифровку
по каждому компоненту — она видна в диагностике и списке вариантов.

## Ограничения и отказоустойчивость

- Параллельность — не больше 2 запросов к провайдерам.
- Таймауты: поиск 10 с, потоки 12 с, health 9 с.
- Отмена через токен (`http.createToken`), кеш результатов 2 минуты.
- HTTP 429: учитывается `Retry-After`, выполняется одна повторная попытка.
- Ошибки провайдера не ломают остальные: каждый вызов изолирован.

## Lampac: что нужно для подключения

Lampac — популярный личный сервер. Разные версии и наборы модулей отвечают
по-разному, поэтому включать адаптер «на глаз» нельзя: это означало бы выдумывать схему.

Чтобы включить `lampac`:

1. Укажите адрес своего сервера: **Настройки → TVSMART → Lampac**.
2. Пришлите тестовые ответы (без токенов) на:
   - поиск: `GET /lite/withsearch?title=...`;
   - список источников/балансеров;
   - получение ссылки на поток.
3. Подтвердите письменно, что использование API и контента разрешено для вашего сервера.
4. После этого метод `search/getStreams` заполняется реальными запросами, а `enabled`
   меняется на `true`. До этого провайдер возвращает ошибку `unverified`.

Что уже работает без контракта: `healthCheck()` — проверяет, что сервер отвечает,
и честно пишет, что контракт источников не подтверждён.

**Локальная проверка (декабрь 2026).** Готовый Lampac NextGen действительно запускается
без VPS на обычном ПК с .NET 10: `/version`, `/online.js`, `/lite/withsearch`,
`/lite/events` + `/lifeevents` отвечают по HTTP; поиск без ключей реально отдает
элементы у `vkmovie`, `rutubemovie`, `filmix`, `hdvb`, `aladin`, `phantom`, `lift`,
`kodik`; фильмы и серии различаются по `serial`. Это не делает адаптер TVSMART
готовым: ответы `/lite/*` — это HTML-списки Lampa, а не нормализованный контракт
TVSMART, и HTTPS-страница не должна вызывать HTTP-сервер. Подробности и таблица
проверок — в [docs/LAMPAC.md](LAMPAC.md). Провайдер остаётся выключенным.

## Партнёрский провайдер

`src/online/providers/partner.js` — шаблон. Для реального подключения нужны:

- договор с правообладателем/агрегатором;
- тестовый аккаунт и документация на поиск и выдачу ссылки;
- подписанные URL и политика лимитов;
- разрешение показывать контент в Lampa.

Токены нельзя хранить в публичном репозитории: только настройки пользователя
или серверный прокси. Шаблон не возвращает данных и не регистрируется активным.

## Как добавить свой провайдер

1. Создайте `src/online/providers/my.js`.
2. Реализуйте интерфейс выше. Используйте `common.normalizeItem`, `normalizeStream`,
   `dedupe`, `timeout`.
3. Добавьте модуль в `REGISTRY` в `src/online/providers/index.js`.
4. Поставьте `enabled: false`, пока не проверили реальные ответы.
5. Добавьте unit-тест с моками и запись в этот документ.
6. Соберите: `npm run build`.

Не добавляйте секреты, пиратские API и фиктивные данные: такой провайдер не пройдёт ревью.
