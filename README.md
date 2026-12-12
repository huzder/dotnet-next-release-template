# Общие workflows для .NET

Эта ветка обслуживает проекты на базе [шаблона main](https://github.com/huzder/dotnet-next-release-template/tree/main). Она содержит только вызываемые workflows. Её не нужно копировать в проекты. Все вызовы в main ссылаются на `huzder/dotnet-next-release-template/.github/workflows/<имя>.yml@automation`.

## Обновление

Редактируйте файлы в workflows/ и исходники в .github/scripts, .github/vendor или .github/Release.targets. Запустите `python3 render.py` и включите обновлённые .github/workflows/*.yml в тот же коммит. Перед публикацией запустите `python3 render.py --check`, `node test.mjs` и `actionlint .github/workflows/*.yml`. После обновления ветки automation новые запуски в подключённых проектах используют эту версию.

GitHub Actions выполняет checkout вызывающего проекта. Поэтому генератор включает нужные исходники прямо в YAML. Они разворачиваются во временном каталоге runner и не попадают в Git или сборку проекта. Один запуск использует код своей версии YAML. Секреты окружений stack-admin и nuget берутся из вызывающего репозитория. Не выдавайте доступ на изменение automation недоверенным пользователям.

Проверка сценариев OIDC и статусов GitHub без сетевой отправки запускается командой `python3 test_publication.py` (требуются PyYAML, Bash и jq). Локальный тест завершения использует готовый пакет и соответствующий файл метаданных. Выполните `python3 test_package.py путь/пакет.nupkg путь/nuget-release.json`. Запросы к внешним сервисам в тесте имитируются.

## Готовые компоненты и границы автоматизации

| Этап | Реализация |
|---|---|
| GitHub API, авторизация, постраничная загрузка | [actions/github-script v8](https://github.com/actions/github-script/tree/v8) с Octokit |
| Проверка имени тега | [git check-ref-format](https://git-scm.com/docs/git-check-ref-format) |
| Тестирование и упаковка | [actions/setup-dotnet](https://github.com/actions/setup-dotnet), dotnet test, [dotnet pack](https://learn.microsoft.com/dotnet/core/tools/dotnet-pack) и статический файл .github/Release.targets |
| OIDC и отправка пакета | [NuGet/login](https://github.com/NuGet/login) и dotnet nuget push |
| Проверка индексации | [Link Foundation, wait-for-nuget.mjs](https://github.com/link-foundation/csharp-ai-driven-development-pipeline-template/blob/main/scripts/wait-for-nuget.mjs) |
| Чтение и публикация существующего черновика | [gh release view](https://cli.github.com/manual/gh_release_view) и [gh release edit](https://cli.github.com/manual/gh_release_edit) |

Модуль Link Foundation скопирован без изменений в .github/vendor/link-foundation вместе с LICENSE (Unlicense). Git blob SHA `e0f7997f5ffc683c329c774bf967fb07072f59dc`. Для сверки выполните `git hash-object .github/vendor/link-foundation/wait-for-nuget.mjs`. Отдельная установка Bun не нужна.

В шаблоне остаются правила конкретного процесса. Это формирование очереди из Next Release, одобрение владельцем, перенос README в Issue, сборка линейной истории, применение заданного тега, наполнение описания и сверка содержимого NuGet. Стандартный gh-stack допускает несколько открытых PR одновременно. Полный workflow Link Foundation управляет версией и создаёт дополнительный коммит. Поэтому эти процессы целиком не подключены.

Для локальной проверки запустите `node test.mjs` и `actionlint .github/workflows/*.yml`. В GitHub Actions разрешите использование actions/github-script@v8. Инструкция установки находится в README ветки main.

## Административный workflow

Вызов setup.yml из основной ветки исходного шаблона закреплён на SHA этой ветки automation. При изменении setup.mjs или rules.mjs выполните python3 render.py, проверьте node test_setup.mjs и обновите SHA в вызывающем файле отдельным PR после ревью. Автоматически передавать административный токен будущим версиям ветки automation нельзя. Workflow использует только GH_SETUP_TOKEN из окружения repository-setup, без checkout проекта и без передачи токена в целевые репозитории.
