# TVSMART

Три независимых плагина для [Lampa](https://github.com/yumata/lampa-source) под общим брендом **TVSMART**.

| Плагин | Файл | Назначение |
|---|---|---|
| **TVSMART Test** | [`test.js`](https://luxx777-collab.github.io/tvsmart/test.js) | Проверка установки Lampa, реальное MP4/HLS, диагностика |
| **TVSMART Online** | [`online.js`](https://luxx777-collab.github.io/tvsmart/online.js) | Кнопка на карточке фильма, выбор источника, открытый каталог |
| **TVSMART Clips** | [`clips.js`](https://luxx777-collab.github.io/tvsmart/clips.js) | Отдельный каталог нейтральных клипов: поиск, категории, страницы |

- Репозиторий: <https://github.com/luxx777-collab/tvsmart>
- Страница проекта: <https://luxx777-collab.github.io/tvsmart/>
- Версия: **1.1.0**

## Установка за минуту

1. Откройте Lampa → **Настройки** → **Расширения**.
2. Вставьте адрес плагина в поле «Ссылка на плагин» и нажмите «Добавить»:

   ```
   https://luxx777-collab.github.io/tvsmart/test.js
   https://luxx777-collab.github.io/tvsmart/online.js
   https://luxx777-collab.github.io/tvsmart/clips.js
   ```

3. Перезапустите Lampa.

Оба файла — самостоятельные ES5-бандлы. Сборка на стороне пользователя не нужна, Node.js не нужен. Каждый плагин ставится отдельно и работает независимо.

Подробнее: [docs/INSTALL.md](docs/INSTALL.md).

## Что реально работает

### TVSMART Test

- Запуск **MP4** (Caminandes, 1080p, archive.org) через штатный плеер Lampa.
- Запуск **HLS** (Mux, 5 качеств) через штатный плеер Lampa.
- Открытый фильм (Elephants Dream) из архива.
- Проверка доступности источников: HTTP-статус, HTTPS, реальный контейнер.
- Информация о фильме из карточки или «Нет данных».
- Информация об устройстве и платформе.
- Диагностика: версия, версия Lampa, платформа, состояние API, доступность плеера,
  состояние источников, последняя ошибка, время до старта видео.
- Очистка диагностики, однократное уведомление о подключении.

### TVSMART Online

- Кнопка **TVSMART** на полной карточке фильма, пункт в контекстном меню, раздел
  **Настройки → TVSMART**, собственный открытый каталог.
- Меню: Смотреть · Продолжить просмотр · Выбрать источник · Качество · Озвучка ·
  Другие варианты · Открытый каталог · Прямая ссылка · Настройки · Диагностика.
- Провайдеры: `DemoProvider`, `DirectUrlProvider`, `OpenCatalogProvider`,
  `LampacProvider` (выключен до контракта), `PartnerProviderTemplate` (выключен).
- Единый интерфейс: `init / search / getSeasons / getEpisodes / getVoices /
  getStreams / resolveStream / healthCheck / destroy` и нормализованный поток.
- Рейтинг: **30% успех · 20% скорость · 20% озвучка · 15% качество ·
  10% без рекламы · 5% прошлый выбор**.
- Ограничение параллельности (2), таймауты, отмена, кеш, обработка HTTP 429.
- Своя история просмотра и продолжение с реальной позиции.
- Диагностика провайдеров, каталога, кеша и времени до первого кадра.

### TVSMART Clips

- Отдельный пункт **TVSMART Clips** в главном меню и контекстном меню.
- Каталог нейтральных открытых роликов (MP4 и HLS) со страницами по 6–24.
- Локальный поиск и категории.
- Экран ролика: Смотреть · Сведения · Назад.
- Своя HTTPS-ссылка на MP4 или HLS.
- Проверка прав до загрузки: неизвестные права, `restricted`, HTTP, неизвестный
  формат и истёкший срок отклоняются, причина попадает в отчёт.
- Доказательство воспроизведения: первый кадр, позиция, «5+ секунд».
- Хранилище только `tvsmart_clips_`; без рекламы, аккаунтов и аналитики.
- Раздел для взрослых материалов не реализован.

## Проверенные источники

Все адреса ниже проверены ranged-GET запросом (HTTP 206, `video/mp4`, сигнатура `ftyp`)
и реальным воспроизведением в Chrome. HLS проверен через hls.js.

| Фильм | Тип | Измеренное разрешение | Лицензия |
|---|---|---|---|
| Caminandes: Llama Drama | MP4 | 1920×1080 | CC BY 3.0 |
| Big Buck Bunny (Mux) | HLS | 320×184 по умолчанию, 5 качеств в манифесте | CC BY 3.0 |
| Elephants Dream | MP4 | 426×240 | CC BY 3.0 US |
| Big Buck Bunny | MP4 | 640×360 | CC BY 3.0 |
| Sintel | MP4 | 564×240 | CC BY 3.0 |
| Tears of Steel | MP4 | 862×360 | CC BY 3.0 |
| Caminandes 2: Gran Dillama | MP4 | 1920×1080 | CC BY 3.0 |
| Caminandes 3: Llamigos | MP4 | 1920×1080 | CC BY 3.0 |
| Cosmos Laundromat: First Cycle | MP4 | 1920×804 | CC BY 4.0 |
| Flower (MDN) | MP4 | 960×540 | тестовый материал MDN |

TVSMART не хранит видео у себя и не использует GitHub Pages как видеохостинг.
Права принадлежат авторам, лицензии указаны в карточках каталога.

## Тесты

| Набор | Команда | Результат |
|---|---|---|
| Модульные | `npm run test:unit` | 36 / 36 |
| ES5 и безопасность | `npm run test:es5` | 3 бандла OK |
| Медиа по сети | `npm run test:media` | 10 URL, 0 ошибок |
| Браузерные | `npm run test:browser` | 43 / 43 |
| Воспроизведение | `npm run test:playback` | 10 URL, 0 ошибок |

## Статус проверки

| Область | Статус |
|---|---|
| ES5-синтаксис трёх бандлов | **Подтверждено** (Acorn, ecmaVersion 5) |
| Меню, карточка, контекстное меню, настройки | **Подтверждено** (Playwright, модель API Lampa 3.5.3) |
| Каталог, поиск и категории Clips | **Подтверждено** (13 модульных + 18 браузерных проверок) |
| Реальное MP4/HLS в Chrome | **Подтверждено** (10 URL, `tests/playback-check.js`) |
| Реальный телевизор (Tizen/WebOS/Android TV) | **Не проверено** — нет устройств |
| Живой сервер Lampa | **Частично проверено** — API сверено с исходниками 3.5.3 |
| Lampac | **Требует подключения** — провайдер выключен |
| Партнёрский балансер | **Не подключён** — только шаблон |
| Раздел Private (18+) | **Не реализован** — только изоляция и документ |

Подробный отчёт и методика: [docs/TESTING.md](docs/TESTING.md).

## Разработка

```bash
npm install
npm run build        # собирает test.js, online.js и clips.js из src/
npm test             # build + unit + ES5 + проверка медиа
npm run test:browser # Playwright, модель API Lampa
npm run test:playback # реальное воспроизведение в Chrome
npm run serve        # локальный сервер на http://127.0.0.1:8123/
```

Исходники:

- `src/test/main.js` — TVSMART Test.
- `src/online/` — TVSMART Online: `core/`, `providers/`, `player.js`, `ui.js`, `main.js`.
- `src/clips/` — TVSMART Clips: `core/policy.js`, `core/providers.js`, `player.js`, `ui.js`, `main.js`.
- `data/catalog.json` — открытый каталог, встраивается в бандл и публикуется на Pages.
- `data/clips-demo.json` — нейтральный каталог Clips.
- `tools/build.js` — сборщик без зависимостей.
- `tests/` — unit, ES5, медиа, браузерные и playback-тесты.

Архитектура и правила: [DEVELOPMENT.md](DEVELOPMENT.md).
Контракт провайдеров: [docs/PROVIDERS.md](docs/PROVIDERS.md).

## Документация

- [docs/INSTALL.md](docs/INSTALL.md) — установка и первая проверка.
- [docs/CLIPS.md](docs/CLIPS.md) — TVSMART Clips: каталог, политика, изоляция.
- [docs/TESTING.md](docs/TESTING.md) — что и как проверено, таблица статусов.
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — типовые проблемы.
- [docs/PROVIDERS.md](docs/PROVIDERS.md) — интерфейс провайдеров и контракт Lampac.
- [docs/MONETIZATION.md](docs/MONETIZATION.md) — честная монетизация без навязанных подписок.
- [docs/RESEARCH.md](docs/RESEARCH.md) — исследование API Lampa, на котором всё построено.
- [CHANGELOG.md](CHANGELOG.md) — изменения версий.

## Лицензия

Код плагинов — MIT. Видеоматериалы сохраняют лицензии авторов (Creative Commons),
указанные в карточках. TVSMART не является правообладателем фильмов каталога.
