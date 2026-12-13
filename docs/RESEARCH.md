# Исследование API Lampa

Всё, что использует TVSMART, сверено с исходниками Lampa. Версия-ориентир:

- Репозиторий: <https://github.com/yumata/lampa-source>
- Коммит: `a252b3c384ecd33c8bd8424e4cc79e84bff3fb7c`
- Версия в манифесте: **3.5.3**

Ниже — только проверенные факты, без предположений. Там, где поведение зависит
от версии, это указано.

## Загрузка плагинов

Внешний плагин загружается как обычный `<script>` с параметрами
`?reset=&origin=&logged=`. Сервер обязан отдавать JavaScript MIME
(`application/javascript`), иначе браузер откажется исполнять файл.
Поэтому на GitHub Pages нужен `.nojekyll` и правильные заголовки.

Плагин не должен полагаться на `DOMContentLoaded`: Lampa может быть уже готова.
Правильный порядок:

```js
if (window.appready) init()
else Lampa.Listener.follow('app', function (e) {
  if (e.type === 'ready') init()
})
```

Глобальный флаг (`window.tvsmart_*_ready`) защищает от повторной инициализации,
если плагин загрузили дважды.

## Manifest.plugins

`Lampa.Manifest.plugins` — массив с геттером и сеттером, который **добавляет**
объект в массив. Присваивание одиночного объекта корректно:

```js
Lampa.Manifest.plugins = {
  type: 'video',
  version: '1.0.0',
  name: 'TVSMART',
  description: '...',
  component: 'tvsmart',
  onContextMenu: function () { ... },
  onContextLauch: function (card) { ... }
}
```

Потребители перебирают `Manifest.plugins.forEach(...)`. Чтобы пункт появился
в разделе «Плагины» контекстного меню карточки, нужны одновременно:

- `type === 'video'`;
- `onContextMenu`;
- `onContextLauch` (историческое написание, не `onContextLaunch`).

`onContextLauch(card)` получает объект карточки фильма.

## Полная карточка

Событие: `Lampa.Listener.follow('full', handler)`.
Полезный тип: `complite` (именно так в исходниках).

```js
{
  type: 'complite',
  body: jQuery,          // корень полной карточки
  data: { movie: card }  // данные фильма
}
```

Кнопки лежат в `.full-start-new__buttons`, сама кнопка имеет классы
`.full-start__button.selector`. Если добавить элемент с `selector`, он попадает
в нативную навигацию пульта. Контейнер `.buttons--container` не подходит:
логика группировки может «съесть» пользовательскую кнопку.

Итог: добавляем свой `div.full-start__button.selector` в `.full-start-new__buttons`
и вешаем `hover:enter`.

## Плеер

`Lampa.Player.play(data)` — штатный плеер. Поддерживает MP4, HLS и DASH.
Полезные поля:

```js
{
  url: 'https://...',
  title: 'Название',
  quality: { '1080p': url1, '720p': url2 }, // карта качеств
  timeline: { time: 123 },                  // продолжить с позиции
  card: { id: 1, title: '...' },            // карточка Lampa
  subtitles: [ ... ]
}
```

Если в `quality` только один элемент, Lampa удаляет карту и играет `url`.
Lampa может переопределить стартовое качество своей настройкой
`video_quality_default`, поэтому TVSMART не гарантирует конкретный уровень
при старте HLS.

События `Lampa.PlayerVideo.listener`:

- `timeupdate` → `{ current, duration }`;
- `canplay`, `error`, `ended`, `videosize` → размеры кадра.

`Lampa.PlayerVideo.video()` возвращает DOM-элемент `<video>`.
`Lampa.Player.listener` шлёт `destroy` при закрытии плеера.

`Lampa.Timeline.link(card)` создаёт объект таймлайна; TVSMART использует его,
если карточка есть, но собственную историю хранит отдельно — Lampa Timeline
не является источником истины для «Продолжить просмотр».

## Select и Modal

`Lampa.Select.show({ title, items, onSelect, onBack })`:

- закрывается сам;
- восстанавливает контроллер, ручной `Controller.toggle` не нужен;
- элементы поддерживают `title`, `subtitle`, `template`, `icon`, `separator`,
  `hide`, `selected`, `picked`.

`Lampa.Modal.open({ title, html, buttons, size, mask, onBack })` принимает
jQuery-объект в `html`. Кнопки — `{ name, onSelect }`.

`Lampa.Noty.show(text)` вставляет текст через `.html(...)`, поэтому **любые
внешние данные нужно экранировать**. TVSMART всегда пропускает строки через
`util.esc`.

## Настройки

`Lampa.SettingsApi.addComponent({ component, name, icon })`.
`Lampa.SettingsApi.addParam({ component, param, field, onChange })`.

Типы параметров:

- `trigger` — переключатель;
- `select` — `values` объектом;
- `input` — обязателен `values: ''`, иначе `Params.update` падает;
- `button`, `static`, `title`.

`Storage.field(name)` возвращает строку, поэтому флаги приходят как
`true`, `'true'` или `'1'`. TVSMART разбирает все три варианта.
`Storage.get/set` работают с JSON.

## Ввод текста

`Lampa.Input({ input, onSearch, onBack })` — это `SearchInput`.
После закрытия клавиатуры контроллер нужно вернуть вручную, если открываете
своё меню поверх. TVSMART делает это через повторное открытие меню.

## Платформа и версия

- `Lampa.Platform.get()` — строка платформы;
- `Lampa.Platform.version()` — версия;
- `Lampa.Manifest.app_version`, `app_digital` — версия Lampa.

## Ограничения, которые важно знать

1. `archive.org` и `media.w3.org` не отдают `Access-Control-Allow-Origin`.
   XHR-проверка из браузера видит CORS-ошибку, но `<video>` играет.
   Поэтому TVSMART не помечает такие источники сломанными.
2. `media.w3.org/2010/05/bunny/movie.mp4` в Chrome даёт
   `PIPELINE_ERROR_DECODE` (кодек). Источник заменён на Caminandes с archive.org.
3. Реальные разрешения файлов на archive.org не совпадают с суффиксом имени.
   TVSMART указывает измеренные значения (например, 640×360 вместо «720p»).
4. HLS через hls.js стартует с низкого уровня (`320×184` в тесте), даже если
   в master есть 1080p. Это поведение адаптивного плеера, а не ошибка каталога.
5. `Manifest.plugins` — массив, а не объект. Присваивание объекта работает
   благодаря сеттеру, но читать нужно `.forEach`/индексы.
6. Старые телевизоры не поддерживают современный синтаксис, поэтому бандлы
   собираются в ES5 и проверяются Acorn.
