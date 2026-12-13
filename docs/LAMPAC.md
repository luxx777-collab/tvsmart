# Lampac: локальная проверка (без VPS)

Документ фиксирует результат проверки готового [Lampac NextGen](https://github.com/lampac-nextgen/lampac)
на обычном Windows-компьютере. TVSMART не изменялся: провайдер `lampac` остаётся выключенным,
пока не подтверждён контракт на контент и схема ответов.

## Условия проверки

- Репозиторий `lampac-nextgen/lampac`, `main`, commit `d206551a71ccecd35477f310fc91d8cd`.
- Среда: Windows, .NET SDK 10.0.405 и ASP.NET Core Runtime 10.0.16, установленные локально
  во временную папку; Docker отсутствовал; VPS не использовался.
- `dotnet build Core/Core.csproj -c Release` прошёл; `dotnet publish` завершился ошибкой
  `TransformWebConfig` из-за отсутствующего в SDK `System.Reflection.MetadataLoadContext`,
  поэтому запуск выполнен из каталога сборки с подключёнными `module/`, `data/`, `plugins/`.
- Сервер слушал `http://127.0.0.1:9118`; все модули VOD загрузились и скомпилировались.
- Пробы: `/lite/{provider}?title=...&year=...&serial=...` для «Интерстеллар» (2014, фильм),
  «Слово пацана» (2023, сериал), «Наруто» (2002, аниме). Лицензионность выдачи не проверялась.

## Что реально проверено запуском

| Проверка | Результат |
|---|---|
| `/version?type=hash` | HTTP 200, hash `d206551a71ccecd35477f310fc91d8cd` |
| `/online.js` | HTTP 200, 109091 байт; плагин Lampa отдаётся локально |
| `/lite/withsearch` | HTTP 200, 34 балансера в списке |
| `/lite/events` + `/lifeevents` | HTTP 200, `life=true`, `memkey`, 16 задач проверки источников |
| `/lite/vkmovie` | HTTP 200, 8 элементов; `/proxy/...` вернул `video/mp4`, 311 КБ принято |
| `/lite/rutubemovie` | HTTP 200, 9 элементов; вложенный `play` вернул JSON с `/proxy/...` |
| `/lite/filmix` | HTTP 200, 2 элемента; прямая ссылка на CDN, успешного воспроизведения нет (429) |
| `/lite/hdvb`, `/lite/aladin` | HTTP 200, по 2 элемента; у `aladin` вложенный `video` тоже отдал список |
| `/lite/phantom`, `/lite/lift` | HTTP 200, 8 и 7 элементов |
| `/lite/kodik` (сериал/аниме) | HTTP 200, 18 и 29 элементов; встроенный токен в коде модуля |
| `serial=1` | Фильмы и серии различаются: `filmix`/`hdvb`/`aladin`/`kodik` отдают элементы, `vkmovie`/`rutubemovie` отклоняют сериал |
| CORS | `Access-Control-Allow-Origin` равен origin запроса, `Access-Control-Allow-Private-Network: true`, OPTIONS → 200 |
| Провайдеры без ответа для тестового тайтла | `collaps`, `ninepeso`, `kinobase`, `veoveo`, `vibix`, `gencit`, `rudub`, `kinoteatrkg`, `lordfilm`, `zetflix` и др.: 503/пусто — причина не в оплате, а в доступности источника |
| Модули, выключенные по умолчанию | `rezka`, `spectre`, `fancdn`, `flixcdn`, `mirage`, `getsTV`, `iRemux`, `SakhTV`, `anilibria`, `animelib`, `animego`, `autoembed`, `playembed`, `rgshows`, `smashystream`, `twoembed`, `kinoUkr` — при обращении 403 `disable` |

## Выводы

1. **Без платных ключей.** В собранной конфигурации работают `vkmovie`, `rutubemovie`,
   `filmix` (бесплатный уровень), `hdvb`, `aladin`, `phantom`, `lift`, `kodik` (со встроенным
   в модуль токеном). Это подтверждено реальными ответами и, для `vkmovie`, потоком MP4.
   Остальные источники тоже не требуют ключа пользователя, но для тестового тайтла не отдали результат.
2. **Своя авторизация.** `rezka.premium`, `kinopub.token` и `vokino.token` требуют аккаунт/ключ.
   `filmix.token` повышает качество, но без него доступен 480p. `kodik.token` рекомендуется,
   хотя модуль содержит встроенный. Для `zetflixDB`/`videoDB` нужны cookie или Chrome,
   `lordfilm` использует сессию и challenge хоста, `redheadsound` вне РФ требует российский proxy.
3. **Фильмы и сериалы.** `/lite/withsearch` содержит оба типа. Реально проверены разветвлённые
   ответы для `serial=0` и `serial=1`; `vkmovie` и `rutubemovie` — только фильмы.
4. **Использование из TVSMART.** Технически адрес `http://192.168.x.x:9118` доступен в локальной
   сети, CORS разрешён. Но готовый `lampac` — это отдельный плагин для Lampa, а не провайдер TVSMART.
   Адаптер `src/online/providers/lampac.js` остаётся выключенным: он умеет только `healthCheck()`,
   а `search/getStreams` возвращают `unverified`. Плюс страница TVSMART на HTTPS не сможет
   вызывать обычный HTTP-сервер из-за mixed content. Включение адаптера — отдельная задача
   с фикстурами реальных ответов и проверкой прав на контент.
5. **Граница.** Запуск без VPS возможен, но это постоянно работающий сервер на домашнем ПК,
   а не статический пилот. Секреты остаются только в `init.conf` на этом сервере.

Ссылки: [Online README](https://github.com/lampac-nextgen/lampac/blob/main/Online/README.md),
[провайдеры Lampac](https://docs.lampac.dev/providers/overview),
[TVSMART providers](PROVIDERS.md), [приватность](PRIVATE.md).
