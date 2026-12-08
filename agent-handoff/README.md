# طابور تسكات بين الـagents

## إيه ده

سيرفر MCP صغير (Node، من غير أي مكتبات) بيعمل طابور تسكات في ملف واحد جوه الريبو:
`.agent-queue/queue.json`. أي أداة تضيفه بتشوف نفس الطابور، فالـ Coder في أداة يسلّم
لـ Reviewer في أداة تانية، والتاريخ كله محفوظ في مكان واحد.

الأدوات: `task_next` · `task_create` · `task_list` · `task_get` · `task_claim` · `task_heartbeat` ·
`task_submit_for_review` · `task_review` · `task_deploy` · `task_comment` · `task_release` · `task_close`.

## الطريقة الأساسية: الأداة اللي مفتوحة هي اللي تسحب الشغل

مش لازم الـwatcher يشغّل حاجة في الخلفية. أي أداة مفتوحة (VS Code Copilot، OpenCode،
Freebuff، Codex) بتكلّم السيرفر وتاخد الشغل بنفسها. تلات أدوار على نفس الطابور:

| الدور | بيسحب إيه | بيقفّل بإيه |
| --- | --- | --- |
| `worker` | تسكات `open` أو `changes_requested` | `task_submit_for_review` |
| `verifier` | تسكات `in_review` | `task_review` |
| `deploy` | تسكات `approved` | `task_deploy` |

كل أداة بتسحب بنداء واحد:

```
task_next {"role":"worker","agent":"opencode"}
```

بيرجّع التسكة وهي محجوزة ليها بلِيز، ومعاها الخطوات الجاية بالظبط. لما مفيش شغل بيرجّع
`task: null`، والأداة بتقول كده وتقف. لما تخلّص، النداء اللي بيقفّل دورها هو التسليم
اللي الدور اللي بعده بيلاقيه. يعني: opencode يبني، Copilot يراجع، وأداة تالتة تعمل
الـcommit والـdeploy — وكل واحدة شايفة نفس الطابور.

نص جاهز تنسخه في أي أداة: `PICK-A-TASK.md`.

## فحص سريع إن كل حاجة متوصّلة

```
node "C:\agent-queue\watcher.mjs" --check
```

بيقولك: الأداة اللي في الإعدادات بتتلاقي فين، هل `opencode run` شغال، الأعلام اللي
النسخة اللي عندك بتقبلها، عدد التسكات، والتسكات المتوقفة. ولو في تسكات اتعملها park
من قبل: `node "C:\agent-queue\watcher.mjs" --unpark`.

## التركيب: مرة واحدة على الجهاز

```
node setup.mjs --global
```

ولو عايز نفس الأمر يشغّل الداشبورد على طول بعده: `node setup.mjs --global --start`
(وبتاخد مسار المشروع زي `start.mjs`: `--start C:\code\myrepo`).

بيعمل تلات حاجات:

1. ينسخ السكربتات في `C:\agent-queue` (أو `~/agent-queue` على لينكس/ماك، وتتغير بـ`--home`).
2. يسجّل السيرفر في إعدادات الأدوات الأربعة على مستوى المستخدم، فالسيرفر شغال في **كل**
   مشروع من غير أي ملف جوه المشروع:

   | الأداة | الملف |
   | --- | --- |
   | VS Code Copilot | `%USERPROFILE%\.copilot\mcp-config.json` |
   | Freebuff | `%USERPROFILE%\.agents\mcp.json` |
   | OpenCode | `%USERPROFILE%\.config\opencode\opencode.json` |
   | Codex CLI | `%USERPROFILE%\.codex\config.toml` |

   بيدمج مع أي سيرفرات موجودة عندك وبيعمل `.bak` قبل أي تعديل، ولو شغلته تاني مابيكررش حاجة.
3. يحط التعليمات في `%USERPROFILE%\.copilot\instructions\queue.instructions.md`،
   وVS Code بيقرا المجلد ده افتراضيًا في كل المشاريع.

بعد كده: `Ctrl+Shift+P` ← `Reload Window`، ووافق على نافذة trust بتاعة السيرفر.

لو عندك نسخة قديمة في `C:\agent-queue`: شغّل `setup.mjs --global` تاني وهو بيستبدل السكربتات
ويسيب `watcher.config.json` زي ما هو (بيصلّح `queueCli` بس لو كان بيشاور على مسار مش موجود).

لو مش عايز `setup.mjs` يلمس مجلد الـhome بتاعك، الملفات اللي بيكتبها موجودة في الشنطة
زي ما هي، تقدر تنسخها بإيدك: `templates/mcp.copilot.json` و `instructions/queue.instructions.md`.

## التشغيل اليومي

من جوه مجلد المشروع:

```
node C:\agent-queue\start.mjs
```

بيشغّل الداشبورد والـwatcher مع بعض في ترمينال واحد، وكل سطر متسمّى `[dashboard]` أو `[watcher]`،
وبيفتح المتصفح على `http://localhost:7777` لوحده (لو مش عايزه يفتح: `--no-open`).
لو عايز تشغّل مشروع تاني: `node C:\agent-queue\start.mjs C:\code\myrepo`.
و`Ctrl+C` بيقفل الاتنين.

أو في ترمينالين لوحدهم:

```
node C:\agent-queue\dashboard.mjs     # http://localhost:7777
node C:\agent-queue\watcher.mjs       # المراجعة الأوتوماتيك
```

مفيش أي خطوة يدوية جوه المشروع نفسه، ولا ملف بيتضاف للريبو.

## التعليمات اللي على مستوى الجهاز

`queue.instructions.md` بيمشي على كل المشاريع ومحتواه: أي شغل كود يبدأ بـ`task_create`،
ياخدها بـ`task_claim`، يعمل `task_heartbeat` وهو شغال، ويسلّم بـ`task_submit_for_review`
بالخمس حقول؛ وأي مراجعة تبدأ من `task_list` لحالة `in_review`.

لو عايز تحط الملف في مكان تاني (مثلاً `C:\agent-queue\instructions\`)، ضيف ده في
`settings.json` بتاع المستخدم في VS Code:

```json
"chat.instructionsFilesLocations": {
  ".github/instructions": true,
  ".claude/rules": true,
  "~/.copilot/instructions": false,
  "C:/agent-queue/instructions": true
}
```

ملاحظتين من التوثيق الرسمي: اسم الإعداد الحالي هو `chat.instructionsFilesLocations`،
والملفات لازم تكون بامتداد `.instructions.md` ومعاها `applyTo` (الملف الجاهز فيه `applyTo: "**"`).
و`github.copilot.chat.codeGeneration.instructions` بقى deprecated من VS Code 1.102، فمتعتمدش عليه.
ولو حبيت تعليمات لمشروع واحد بس: `.github/copilot-instructions.md` جوه الريبو (اختياري، مش مطلوب).

## الـwatcher: المراجعة من غير ما تطلبها

`watcher.mjs` بيقرا الطابور كل ثانيتين. أول ما تسكاية توصل `in_review` بيشغّل أداة المراجعة
بالبرومبت الجاهز؛ ولو رجعت `changes_requested` بيشغّل الـ Coder يصلّح ويسلّم تاني، ويفضل
كده لحد `approved`.

الإعداد في `watcher.config.json` (نسخة جاهزة في `C:\agent-queue`، وتقدر تحط نسخة جوه مشروع
معيّن فبتغلب):

```json
{
  "review": { "command": "codex", "args": ["exec", "--sandbox", "workspace-write", "{prompt}"] },
  "coder":  { "command": "codex", "args": ["exec", "--sandbox", "workspace-write", "{prompt}"] },
  "queueCli": "server.mjs",
  "timeoutSec": 900,
  "maxAttempts": 3,
  "pollMs": 2000,
  "cooldownSec": 5
}
```

`{prompt}` هو المكان اللي البرومبت بيتحط فيه. أمثلة أوامر غير تفاعلية من توثيق كل أداة:

| الأداة | الأمر |
| --- | --- |
| Codex CLI | `codex exec --sandbox workspace-write "{prompt}"` |
| OpenCode | `opencode run "{prompt}"` |
| أي أداة عندها سكربت | `node path/to/agent.mjs "{prompt}"` |

Freebuff مش متأكد من أمره غير التفاعلي، فلو هتستخدمه حط الأمر اللي بيشغله في وضع غير تفاعلي،
أو سيب `review` و`coder` على أداة تانية.

الحمايات:

- **مهلة** لكل تشغيل (`timeoutSec`، افتراضي ٩٠٠ ثانية) — لو عدّت، العملية بتتقفل وبتتحسب محاولة.
- **حد أقصى للمحاولات** لكل دورة (`maxAttempts`، افتراضي ٣): كل تسليم جديد للـ Coder بيفتح
  ميزانية مراجعة جديدة، وكل مراجعة بتفتح ميزانية جديدة للـ Coder.
- لو الحد خلص، الـwatcher بيسيب التسكاية زي ما هي ويكتب عليها تعليق «محتاجة إنسان» وبعدها
  مابيلمسهاش تاني (حتى بعد إعادة التشغيل، الحالة محفوظة في `.agent-queue/watcher-state.json`).
- تشغيل واحد في المرة، وسجل كامل لكل تشغيل في `.agent-queue/watcher-runs/`.

`node watcher.mjs --once` دورة واحدة، و`--dry-run` بيطبع البرومبت من غير ما يشغّل حاجة.

## الداشبورد

```
node C:\agent-queue\dashboard.mjs
```

`http://localhost:7777` (البورت يتغير بـ`PORT`).

- ٦ أعمدة حسب الحالة، وكارت لكل تسكاية: العنوان، مين ماسكها، عدّى عليها قد إيه، المهلة
  المتبقية، وعدد مرات رجوعها للطابور.
- فوق: عدد التسكات، نسبة المنجز، عدد اللي في الشغل، ومين شغال دلوقتي.
- اضغط على أي تسكاية: الوصف، الحالة، الملفات، آخر تسليم، ملاحظات المراجعة، والتاريخ كامل.
  لينك مباشر: `http://localhost:7777/?open=T-0008`.
- بيتحدّث لوحده كل ثانيتين من غير refresh.

### تضيف تسكاية من غير ما تفتح أي أداة

الخانة اللي فوق: اكتب السطر الأول عنوان، وبعده الوصف لو حبيت، واضغط **أضف مهمة** (أو Enter).
التسكاية بتنزل في عمود Open على طول.

### تختار مين ينفّذ ومين يراجع

قايمتين فوق: **Coder** و**Reviewer**. اللي تختاره بيتكتب في `watcher.config.json` بتاع المشروع
على طول، والـwatcher بياخده من هناك في الدورة الجاية.

- `codex` ← `codex exec --sandbox workspace-write {prompt}`
- `opencode` ← `opencode run {prompt}`
- حسب الإعداد ← اللي مكتوب عندك في `watcher.config.json` (لو مفيش، القايمة بتقول كده)

### تشغيل وإيقاف الـwatcher

زرار جنبه لمبة: **تشغيل/إيقاف**. الإيقاف بيمنع الـwatcher إنه يبدأ شغل جديد، ولو فيه تشغيل
شغال بيكمّله. اللوج تحت الزرار بيوريك آخر سطر من الداشبورد وآخر سطر من الـwatcher.

### الـAPI (لو حبيت تربطه بحاجة تانية)

- `GET /api/queue` — الطابور كامل + حالة الـwatcher + الإعدادات اللي شغالة.
- `POST /api/tasks` بالشكل `{"title": "...", "description": "..."}` ويرجع `{"ok": true, "id": "T-0012"}`.
- `POST /api/config` بالشكل `{"role": "coder", "tool": "codex"}` (أو `"role": "review"`).
- `POST /api/watcher/start` و`POST /api/watcher/stop`.

## إزاي تدوّر الدورة بإيدك

1. **Coder:** `task_create` أو `task_claim` ← يكتب الكود ← `task_heartbeat` وهو شغال ←
   `task_submit_for_review` بالخمس حقول: الملخص، الملفات، إيه اللي محتاج مراجعة، إزاي تتحقق، النواقص.
2. **Reviewer:** `task_list` بحالة `in_review` ← `task_get` ← `task_review` بقرار `approved`
   أو `changes_requested`، وكل ملاحظة فيها الملف والسطر والمشكلة والأثر والإصلاح.
3. لو رجع `changes_requested`: الـ Coder يصلّح ويبعت تاني بنفس رقم التسكاية.

في VS Code: اختار **Coder** من قايمة الـ Agent، خلّص، وبعدها **Reviewer** في شات جديد.
(أزرار الـhandoff الجاهزة شغالة في الـ Local harness بس، عشان كده الطابور هو الوسيلة اللي
بتشتغل في كل الأدوات.)

## لو أداة وقعت في نص الشغل (failover)

الاستلام (`task_claim`) مهلة، مش علامة دائمة: ٢٠ دقيقة افتراضيًا.

- الأداة الشغالة بتمدها بـ`task_heartbeat`، ولو مفيش heartbeat التسكاية بترجع `open` لوحدها
  أول ما حد يلمس الطابور، وفي تاريخها سطر `lease_expired` فيه مين كان ماسكها.
- أي أداة تانية تاخدها بـ`task_claim` عادي.
- نفس الحكاية للتسكات القديمة اللي ملهاش مهلة مسجلة: بتتحسب من آخر تحديث ليها.
- تغيير المهلة: `lease_minutes` في الاستدعاء، أو `AGENT_QUEUE_LEASE_MINUTES` للجهاز كله.

## لو عايز تسجّل السيرفر لكل مشروع لوحده

الطريقة الافتراضية (فوق) مش محتاجة أي ملف جوه المشروع. لو عايز تسجيل على مستوى المشروع:

```
node setup.mjs --project
```

بيكتب `.mcp.json` (VS Code Copilot) و`.vscode/mcp.json` (Local harness) و`.agents/mcp.json`
(Freebuff) و`opencode.json` (OpenCode) و`.codex/config.toml` (Codex). وسايب `.bak` لأي ملف
كان موجود.

## من غير MCP

```
node C:\agent-queue\server.mjs list
node C:\agent-queue\server.mjs show T-0001
node C:\agent-queue\server.mjs call task_create "{\"title\":\"تجربة\"}"
node C:\agent-queue\server.mjs call task_review @review.json
```

## حاجات لازم تعرفها

- ضيف `.agent-queue/` في `.gitignore` بتاع المشروع — ده ملف حالة محلي مش كود.
- السيرفر بيدور على `.git` لفوق من مجلد الشغل، فالطابور بيتعمل في جذر الريبو اللي مفتوح.
- المسار في إعدادات الأجهزة مطلق. لو نقلت مجلد `agent-queue`، شغّل `node setup.mjs --global` تاني.
- Freebuff بيقرأ `~/.agents/mcp.json` بصيغة `mcpServers` حسب توثيقه، وأول مرة بيسأل
  `Load and run these? [y/N]`.
- لو الأداة بتقرا `.vscode/mcp.json` (الـLocal harness المهجور، هيتشال فبراير ٢٠٢٧) بدل
  إعداد المستخدم، استخدم `--project`.
