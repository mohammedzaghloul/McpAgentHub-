using System.ComponentModel;
using McpAgentHub.Native;
using McpAgentHub.Services;
using ModelContextProtocol.Server;

namespace McpAgentHub.Tools;

/// <summary>Writing text and pressing keys in whatever window has focus.</summary>
[McpServerToolType]
public static class InputTools
{
    [McpServerTool(Name = "send_text")]
    [Description("Types text into the focused control. It tries UI Automation ValuePattern first (exact, supports Arabic and any Unicode) and falls back to simulated Unicode keystrokes. The current content of the field is replaced, not appended.")]
    public static string SendText(
        [Description("The text to type. Arabic and any Unicode are fine.")] string text,
        [Description("Optional part of the target window title. When given, that window is focused first.")] string? window_title = null)
    {
        try
        {
            var result = TextInput.Type(text, window_title);

            if (!result.Ok)
                return Json.Error(result.Error ?? "send_text failed.");

            return Json.Ok(new
            {
                ok = true,
                method = result.Method,
                characters = text.Length,
                note = result.Note
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"send_text failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "send_keys")]
    [Description("Presses keys such as ENTER, TAB, ESC, CTRL+S, ALT+F4 or CTRL+SHIFT+T. Separate several combinations with spaces, for example \"CTRL+A DELETE\".")]
    public static string SendKeys(
        [Description("Key combination(s), for example \"ENTER\", \"CTRL+S\" or \"CTRL+A DELETE\".")] string keys,
        [Description("Optional part of the target window title. When given, that window is focused first.")] string? window_title = null)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(keys))
                return Json.Error("No keys were given.");

            if (!string.IsNullOrWhiteSpace(window_title))
            {
                var window = WindowManager.FindByTitle(window_title);

                if (window is null)
                    return Json.Error(
                        $"No visible window title contains '{window_title}'.",
                        "Call list_windows to see the windows that are open.");

                if (!WindowManager.Focus(window.Handle))
                    return Json.Error(
                        $"Found '{window.Title}' but Windows refused to give it focus.",
                        "If that app runs as administrator, start McpAgentHub as administrator too.");

                Thread.Sleep(200);
            }

            InputSimulator.SendKeySequence(keys);

            return Json.Ok(new { ok = true, keys });
        }
        catch (ArgumentException ex)
        {
            return Json.Error(ex.Message);
        }
        catch (Exception ex)
        {
            return Json.Error($"send_keys failed: {ex.Message}");
        }
    }
}
