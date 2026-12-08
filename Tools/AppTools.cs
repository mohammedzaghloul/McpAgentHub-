using System.ComponentModel;
using McpAgentHub.Services;
using ModelContextProtocol.Server;

namespace McpAgentHub.Tools;

/// <summary>Opening programs and working with their windows.</summary>
[McpServerToolType]
public static class AppTools
{
    [McpServerTool(Name = "open_app")]
    [Description("Opens a Windows program and returns its process id and window title. Accepts a friendly name (antigravity, code, codex, copilot, opencode, chrome, notepad) or a full path to an .exe.")]
    public static async Task<string> OpenAppAsync(
        [Description("Program name such as \"chrome\" or \"code\", or a full path like C:\\Program Files\\App\\app.exe.")] string name,
        [Description("Seconds to wait for the window to appear. Default 15, maximum 120.")] int wait_seconds = 15)
    {
        try
        {
            var result = await AppLauncher.LaunchAsync(name, wait_seconds);

            return Json.Ok(new
            {
                ok = result.Ok,
                requested = result.Requested,
                command = result.Command,
                pid = result.ProcessId,
                windowTitle = result.WindowTitle,
                windowHandle = result.WindowHandle,
                note = result.Note,
                error = result.Error
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"open_app failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "list_windows", ReadOnly = true)]
    [Description("Lists every visible top-level window with its title, process name and process id. Use it to find the exact title for focus_window, send_text or send_keys.")]
    public static string ListWindows()
    {
        try
        {
            var windows = WindowManager.ListWindows()
                .OrderByDescending(window => window.IsForeground)
                .ThenBy(window => window.ProcessName, StringComparer.OrdinalIgnoreCase)
                .Select(window => new
                {
                    title = window.Title,
                    process = window.ProcessName,
                    pid = window.ProcessId,
                    handle = window.Handle,
                    foreground = window.IsForeground
                })
                .ToList();

            return Json.Ok(new { ok = true, count = windows.Count, windows });
        }
        catch (Exception ex)
        {
            return Json.Error($"list_windows failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "focus_window")]
    [Description("Brings a window to the front and gives it keyboard focus. Matches any visible window whose title contains the given text (case-insensitive).")]
    public static string FocusWindow(
        [Description("Part of the window title, for example \"Notepad\" or \"Visual Studio Code\".")] string title_substring)
    {
        try
        {
            var window = WindowManager.FindByTitle(title_substring);

            if (window is null)
                return Json.Error(
                    $"No visible window title contains '{title_substring}'.",
                    "Call list_windows to see the windows that are open.");

            var focused = WindowManager.Focus(window.Handle);

            return Json.Ok(new
            {
                ok = focused,
                title = window.Title,
                process = window.ProcessName,
                pid = window.ProcessId,
                handle = window.Handle,
                note = focused
                    ? null
                    : "Windows refused to move focus to this window. If that app runs as administrator, start McpAgentHub as administrator too."
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"focus_window failed: {ex.Message}");
        }
    }
}
