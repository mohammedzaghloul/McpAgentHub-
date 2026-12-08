# McpAgentHub — سيرفر MCP للتحكم في ويندوز + طابور مهام

سيرفر MCP بيشتغل على **stdio**، بيخلي أي أيجنت MCP (Antigravity / Claude / Codex / أي عميل MCP تاني) يفتح برامج ويندوز، يشوف النوافذ المفتوحة، يركّز على نافذة، يكتب نص، يدوس مفاتيح، ويدير طابور مهام محفوظ على القرص.

مبني على `ModelContextProtocol` 2.4.1 + `Microsoft.Extensions.Hosting`، والتحكم في الواجهات بـ`FlaUI.UIA3` (UI Automation) مع `SendInput` كخطة بديلة.

---

## 1. المتطلبات

- ويندوز 11
- **.NET SDK 8 أو أحدث** (8 أو 9 أو 10 كلهم شغالين): <https://dotnet.microsoft.com/download>
  - الـSDK فيه كل حاجة محتاجها. لو هتشغّل الـdll على جهاز مفيهوش SDK، لازم **.NET Desktop Runtime 8 (x64)** مش الـRuntime العادي، لأن FlaUI بيحتاج `Microsoft.WindowsDesktop.App`.
- إنترنت أول مرة بس، عشان NuGet ينزّل الحزم

اتأكد إن الـSDK متسطب:

```powershell
dotnet --version
```

---

## 2. البناء

```powershell
cd McpAgentHub
dotnet restore
dotnet build -c Release
```

الملف الناتج:

```
McpAgentHub\bin\Release\net8.0-windows\McpAgentHub.dll
```

المسار الكامل مثلًا:

```
C:\Users\Mohamed\McpAgentHub\bin\Release\net8.0-windows\McpAgentHub.dll
```

### تجربة سريعة

```powershell
dotnet "C:\Users\Mohamed\McpAgentHub\bin\Release\net8.0-windows\McpAgentHub.dll"
```

لو فضل ساكت ومقفلش، ده طبيعي: السيرفر مستني رسائل MCP على stdin. اقفله بـ`Ctrl+C`.

---

## 3. ربط السيرفر بالأيجنت

### Antigravity

حط الإعداد في واحد من المسارين:

- `%USERPROFILE%\.gemini\config\mcp_config.json` — لكل المشاريع
- `.agents\mcp_config.json` جوه مجلد المشروع — للمشروع ده بس

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "dotnet",
      "args": [
        "C:\\Users\\Mohamed\\McpAgentHub\\bin\\Release\\net8.0-windows\\McpAgentHub.dll"
      ]
    }
  }
}
```

> غيّر `Mohamed` لاسم المستخدم عندك، وخلي الشرطتين `\\` زي ما هي في JSON.

### Claude Desktop

الملف: `%APPDATA%\Claude\claude_desktop_config.json` — نفس الصيغة بالظبط.

### Codex

عنده ملف إعداد خاص بيه (`%USERPROFILE%\.codex\config.toml`) وفيه قسم لسيرفرات MCP. المهم فيه نفس حاجتين: `command` = `dotnet` و`args` = مسار الـdll.

بعد الحفظ: **اقفل الأيجنت وافتحه تاني**، وبعدها الأدوات هتظهر في قائمته.

---

## 4. الأدوات

| الأداة | بتعمل إيه | مثال للمدخلات |
|---|---|---|
| `open_app` | يفتح برنامج بالاسم أو بالمسار، ويرجع الـPID وعنوان النافذة | `name: "notepad"` |
| `list_windows` | كل النوافذ الظاهرة: العنوان، اسم العملية، الـPID | — |
| `focus_window` | يركّز نافذة بالبحث جوه عنوانها | `title_substring: "Chrome"` |
| `send_text` | يكتب نص في العنصر اللي عليه التركيز (عربي/Unicode مدعوم) | `text: "أهلاً"`, `window_title: "Notepad"` |
| `send_keys` | يدوس مفاتيح أو اختصارات | `keys: "CTRL+S"` |
| `queue_add` | يضيف مهمة للطابور | `task: "راجع الإيميلات"` |
| `queue_next` | ياخد أول مهمة pending ويعلّمها in_progress | — |
| `queue_done` | يعلّم مهمة done ويحفظ النتيجة، ويرجع اللي بعدها | `id: "T-0001"`, `result: "تم"` |
| `queue_list` | كل المهام وحالتها + العدادات | — |

### الأسماء المعروفة في `open_app`

`antigravity`, `code` (VS Code), `codex`, `copilot`, `opencode`, `chrome`, `notepad`

أي اسم تاني بيتبعت لويندوز زي ما هو (PATH / App Paths)، وأي مسار `.exe` كامل بيشتغل برضه.

### المفاتيح المدعومة في `send_keys`

`A-Z`, `0-9`, `F1`–`F24`, `ENTER`, `TAB`, `ESC`, `SPACE`, `BACKSPACE`, `DELETE`, `INSERT`, `HOME`, `END`, `PAGEUP`, `PAGEDOWN`, `UP`, `DOWN`, `LEFT`, `RIGHT`، والمعدِّلات `CTRL`, `SHIFT`, `ALT`, `WIN`.

أكتر من تركيبة؟ افصل بينهم بمسافة: `"CTRL+A DELETE"` أو `"CTRL+S ALT+F4"`.

---

## 5. أمثلة برومبت للأيجنت

- «افتح Notepad واكتب فيه: تجربة كتابة عربي ١٢٣»
- «هاتلي كل النوافذ المفتوحة عندي»
- «ركّز على Chrome واكتب في شريط العنوان: google.com»
- «ضيف للطابور: أفتح VS Code وأعمل build، وبعدين هات المهمة اللي بعدها»
- «شوف الطابور وقولي فيه كام مهمة لسه ما اتعملتش»

---

## 6. الطابور

الملف: `%APPDATA%\McpAgentHub\queue.json` (بيتعمل تلقائيًا أول استخدام).

```json
{
  "version": 1,
  "nextNumber": 3,
  "items": [
    {
      "id": "T-0001",
      "task": "افتح Chrome",
      "status": "done",
      "result": "اتفتح",
      "createdAt": "2026-12-08T01:10:00+02:00",
      "startedAt": "2026-12-08T01:10:05+02:00",
      "completedAt": "2026-12-08T01:10:40+02:00"
    },
    {
      "id": "T-0002",
      "task": "اكتب تقرير المبيعات",
      "status": "in_progress",
      "createdAt": "2026-12-08T01:11:00+02:00",
      "startedAt": "2026-12-08T01:11:02+02:00"
    }
  ]
}
```

الحالات: `pending` → `in_progress` → `done`.

الكتابة آمنة: lock على العملية + كتابة في ملف مؤقت ثم استبدال، فمش بيتلف لو أكتر من أداة كتبت في نفس اللحظة.

---

## 7. إضافة برامجك للقائمة المعروفة

في `Services/AppLauncher.cs` فيه dictionary اسمه `KnownApps`. ضيف سطر زي ده:

```csharp
["telegram"] = new[] { @"%APPDATA%\Telegram Desktop\Telegram.exe", "telegram" }
```

وبعدين `open_app` هيقبل `telegram`.

---

## 8. حل المشاكل

**الأداة مش ظاهرة في الأيجنت**
- اتأكد إن `dotnet --version` شغال في نفس الترمنال اللي بيتشغل منه الأيجنت.
- استخدم مسار كامل للـdll، ومتحطش مسافات غلط في JSON.
- اقفل الأيجنت وافتحه تاني بعد تعديل `mcp_config.json`.

**`Windows refused to move focus` أو الكتابة مش بتوصل**
- البرنامج الهدف شغال كـAdministrator والسيرفر لأ. شغّل الأيجنت (وبالتالي السيرفر) بنفس الصلاحيات.

**الكتابة مش بتوصل خالص في برامج Electron / تطبيقات مرسومة يدوي**
- الأداة بتحوّل تلقائيًا لـ`SendInput`، بس لازم النافذة تكون في المقدمة ومركّز عليها: نادي `focus_window` الأول، وبعدين `send_text`.
- بعض التطبيقات بتحتاج كليك جوه مربع الكتابة الأول عشان تفعّل المؤشر.

**السيرفر بيقفل فورًا أو الأيجنت بيقول "connection closed"**
- في الأغلب حاجة كتبت على stdout. المشروع ده ممنوع فيه `Console.WriteLine`؛ اللوج كله رايح على stderr. لو ضفت كود جديد، متكتبش على stdout.

**الطابور اتلف أو JSON بايظ**
- الملف البايظ بيتنقل لاسم `queue.json.corrupt-<وقت>.json` والسيرفر بيبدأ طابور جديد بدل ما يقع.

**`dotnet` مش معروف**
- أعد تشغيل الترمنال بعد تثبيت الـSDK، أو أضف مسار الـSDK للـPATH.

**`You must install or update .NET ... Framework: 'Microsoft.WindowsDesktop.App'`**
- نزّل **.NET Desktop Runtime 8 (x64)** أو الـSDK، مش الـRuntime العادي.

---

## 9. ملاحظات

- `send_text` **بيستبدل** محتوى الحقل (مسار الـfallback بيعمل `CTRL+A` الأول). لو عايز تكتب بعد الكلام الموجود، استخدم `send_keys` لوحدها أو ضيف `END` قبلها.
- الأدوات دي بتتحكم في الجهاز كله: فتح برامج، كتابة، مفاتيح. خليها على جهازك، ومتشاركش الـdll مع حد.
- كل نتائج الأدوات بترجع JSON فيه `ok` ورسالة `error` مفهومة لو حصلت مشكلة.

---

## 10. بنية المشروع

```
McpAgentHub/
├── McpAgentHub.csproj
├── Program.cs                  ← إعداد الـhost والـstdio transport
├── Json.cs                     ← شكل الـJSON اللي بترجع للأيجنت
├── mcp_config.example.json     ← نموذج إعداد جاهز
├── Native/
│   ├── NativeMethods.cs        ← P/Invoke لـuser32 + SendInput
│   └── InputSimulator.cs       ← كتابة Unicode ودوس مفاتيح
├── Services/
│   ├── AppLauncher.cs          ← فتح البرامج والأسماء المعروفة
│   ├── WindowManager.cs        ← تعداد/بحث/تركيز النوافذ
│   ├── TextInput.cs            ← ValuePattern ثم fallback
│   └── QueueStore.cs           ← طابور المهام على القرص
├── Models/
│   └── QueueItem.cs
└── Tools/
    ├── AppTools.cs             ← open_app / list_windows / focus_window
    ├── InputTools.cs           ← send_text / send_keys
    └── QueueTools.cs           ← queue_add / queue_next / queue_done / queue_list
```
