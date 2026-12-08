using FlaUI.UIA3;

namespace McpAgentHub.Services;

public sealed record TextInputResult(bool Ok, string Method, string? Note, string? Error);

/// <summary>
/// Writes text into the focused control. UI Automation ValuePattern first (exact,
/// works with Arabic), simulated Unicode keystrokes only as a fallback.
/// </summary>
public static class TextInput
{
    public static TextInputResult Type(string text, string? windowTitle)
    {
        if (text is null)
            return new TextInputResult(false, "none", null, "The text is null.");

        if (!string.IsNullOrWhiteSpace(windowTitle))
        {
            var window = WindowManager.FindByTitle(windowTitle);

            if (window is null)
                return new TextInputResult(false, "none", null,
                    $"No visible window title contains '{windowTitle}'. Call list_windows to see what is open.");

            if (!WindowManager.Focus(window.Handle))
                return new TextInputResult(false, "none", null,
                    $"Found '{window.Title}' but Windows refused to give it focus. If that app runs as administrator, start McpAgentHub as administrator too.");

            Thread.Sleep(200);
        }

        string? automationNote;

        try
        {
            using var automation = new UIA3Automation();
            var focused = automation.FocusedElement();
            var valuePattern = focused?.Patterns.Value.PatternOrDefault;

            if (valuePattern is not null && !valuePattern.IsReadOnly)
            {
                valuePattern.SetValue(text);
                return new TextInputResult(true, "UIA.ValuePattern", null, null);
            }

            automationNote = focused is null
                ? "No focused UI Automation element was found, so the text was typed with simulated keystrokes."
                : "The focused control has no writable ValuePattern, so the text was typed with simulated keystrokes.";
        }
        catch (Exception ex)
        {
            automationNote = $"UI Automation could not set the text ({ex.Message}), so the text was typed with simulated keystrokes.";
        }

        try
        {
            ReplaceAll();
            Native.InputSimulator.TypeText(text);
            return new TextInputResult(true, "SendInput.Unicode", automationNote, null);
        }
        catch (Exception ex)
        {
            return new TextInputResult(false, "SendInput.Unicode", automationNote,
                $"Could not type the text: {ex.Message}");
        }
    }

    /// <summary>Selects the current content so typed text replaces it instead of appending.</summary>
    private static void ReplaceAll()
    {
        Native.InputSimulator.SendKeySequence("CTRL+A");
        Thread.Sleep(60);
    }
}
