# Источники данных и материалов

## Места, карты и рекомендации

* Справочник `server/data/world.tsv.gz` построен на основе данных [GeoNames](https://www.geonames.org/). Наборы cities15000, alternateNamesV2 и countryInfo получены из [экспорта GeoNames](https://download.geonames.org/export/dump/). Условия указаны в [описании выгрузки](https://download.geonames.org/export/dump/readme.txt), лицензия [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). Изменения включают фильтрацию названий, объединение языковых вариантов, русские имена стран через Intl.DisplayNames, выбор полей и сжатие. Справочник содержит 34 280 городов и 244 кода стран и территорий.
* Веб-клиент и Android используют MapLibre и [OpenFreeMap](https://openfreemap.org/). Карта содержит данные [OpenStreetMap и его участников](https://www.openstreetmap.org/copyright) и [OpenMapTiles](https://openmaptiles.org/). В iOS используется MapKit. Дополнительный поиск адресов требует ключа [MapTiler](https://docs.maptiler.com/cloud/api/geocoding/).
* Базовая таблица `server/data/wages.tsv` содержит 177 строк по странам и территориям. Источник данных о заработке, [ILOSTAT Международной организации труда](https://ilostat.ilo.org/data/). Использованы [почасовые](https://rplumber.ilo.org/data/indicator/?id=EAR_EHRA_SEX_CUR_NB_A&sex=SEX_T&classif1=CUR_TYPE_USD&format=.json) и [месячные](https://rplumber.ilo.org/data/indicator/?id=EAR_EMTA_SEX_CUR_NB_A&sex=SEX_T&classif1=CUR_TYPE_USD&format=.json) показатели в долларах США для обоих полов. Год и код показателя сохраняются. Пересчёт месячной суммы, ограничение по году и коэффициенты камеры определены в проекте. Официальной рекомендацией цены сервиса эти вычисления не являются.
* Курс для рекомендаций загружается из [TonAPI](https://tonapi.io/v2/rates?tokens=ton&currencies=usd). Наблюдение старше 48 часов не используется для пересчёта ставки в GRAM.

В течение работы сервер раз в сутки проверяет необходимость обновления курса и статистики. Интервал для статистики составляет 90 дней. Для повторной генерации начальных файлов запустите `python scripts/catalog.py` из корня проекта с Python 3.11+ и Node.js с полной поддержкой ICU. Скрипт использует локальный кеш в `.local`. Для получения свежих выгрузок запустите его в чистой рабочей копии. Выгрузка вариантов названий занимает значительный объём. Сгенерированные файлы уже включены, обычный запуск не требует повторной загрузки.

## Камера и интерфейс

Панорамы Токио, Стамбула и Парижа, портрет исполнительницы и иллюстрация витрины в `web/public/landing/` созданы с помощью OpenAI ImageGen и сохранены в формате WebP. Интерактивная прогулка использует заранее подготовленные изображения и фразы из `shared/commands.json`. Цена в ответе исполнителя приведена для примера.

Веб-версия использует [MediaPipe Face Detector](https://ai.google.dev/edge/mediapipe/solutions/vision/face_detector), модель [BlazeFace Short Range, float16, версия 1](https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite). Контрольная сумма SHA-256 файла `web/public/models/face.tflite` равна `b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f`. Библиотеки обработки берутся из пакета `@mediapipe/tasks-vision` при сборке.

В Android применяется [ML Kit Face Detection](https://developers.google.com/ml-kit/vision/face-detection/android), в iOS [Vision](https://developer.apple.com/documentation/vision/vndetectfacerectanglesrequest). Для передачи используется [LiveKit](https://docs.livekit.io/). Веб-шрифт [Inter](https://rsms.me/inter/) включается через Fontsource. Иконки интерфейса взяты из [Lucide](https://lucide.dev/license). Логотип Munosapien и обозначения исполнителей в проекте самостоятельные.

Для карточек и демонстрации используются фотографии, полученные через [Unsplash](https://unsplash.com/license). Ссылки содержат параметры обрезки и размера изображения.

| Файл в `web/public/cities` | Изображение |
| --- | --- |
| tokyo.webp | [Unsplash](https://images.unsplash.com/photo-1542051841857-5f90071e7989?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| tokyo-b.webp | [Unsplash](https://images.unsplash.com/photo-1536098561742-ca998e48cbcc?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| tokyo-c.webp | [Unsplash](https://images.unsplash.com/photo-1533050487297-09b450131914?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| paris.webp | [Unsplash](https://images.unsplash.com/photo-1502602898657-3e91760cbb34?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| istanbul.webp | [Unsplash](https://images.unsplash.com/photo-1524231757912-21f4fe3a7200?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| new-york.webp | [Unsplash](https://images.unsplash.com/photo-1534430480872-3498386e7856?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| london.webp | [Unsplash](https://images.unsplash.com/photo-1513635269975-59663e0ac1ad?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| rome.webp | [Unsplash](https://images.unsplash.com/photo-1552832230-c0197dd311b5?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| bangkok.webp | [Unsplash](https://images.unsplash.com/photo-1508009603885-50cf7c579365?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |
| dubai.webp | [Unsplash](https://images.unsplash.com/photo-1512453979798-5ea266f8880c?w=1440&h=1024&fit=crop&crop=entropy&q=82&fm=webp) |

[Тестовый портрет](https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=640&h=640&fit=crop&fm=jpg) находится в `web/tests/fixtures`. Он используется только для воспроизводимой проверки маскирования.

## Интерфейсы внешних сервисов

* [Model Context Protocol](https://modelcontextprotocol.io/specification/latest) и [авторизация MCP](https://modelcontextprotocol.io/specification/latest/basic/authorization).
* [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode/), [MiniMax](https://platform.minimax.io/docs/api-reference/text-openai-api), [Jev](https://api.typesafe.ai/redoc) и [Google Cloud Translation](https://cloud.google.com/translate/docs/reference/rest/v2/translate).
* [Обработка платежей GRAM в TON](https://docs.ton.org/applications/payments/gram) и [TON Center API v3](https://toncenter.com/api/v3/).
* [Правила резервного копирования данных Android](https://developer.android.com/identity/data/autobackup).

При распространении сборок сохраните необходимые уведомления о лицензиях используемых библиотек, данных и моделей.
