using System.ComponentModel;
using System.Diagnostics;

namespace McpAgentHub.Services;

public sealed record LaunchResult(
    bool Ok,
    string Requested,
    string? Command,
    int? ProcessId,
    string? WindowTitle,
    long? WindowHandle,
    string? Note,
    string? Error);

/// <summary>Starts Windows programs by friendly name or by path and waits for their window.</summary>
public static class AppLauncher
{
    // Add your own programs here: friendly name -> candidate paths or commands.
    // A bare name is handed to the Windows shell, which resolves PATH and App Paths.
    private static readonly Dictionary<string, string[]> KnownApps = new(StringComparer.OrdinalIgnoreCase)
    {
        ["antigravity"] = new[]
        {
            @"%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe",
            @"%LOCALAPPDATA%\Programs\Google\Antigravity\Antigravity.exe",
            @"%PROGRAMFILES%\Antigravity\Antigravity.exe",
            "antigravity"
        },
        ["code"] = new[]
        {
            @"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe",
            @"%PROGRAMFILES%\Microsoft VS Code\Code.exe",
            "code"
        },
        ["codex"] = new[]
        {
            @"%LOCALAPPDATA%\Programs\codex\codex.exe",
            "codex",
            "codex.cmd"
        },
        ["copilot"] = new[]
        {
            "copilot",
            "copilot.cmd"
        },
        ["opencode"] = new[]
        {
            @"%LOCALAPPDATA%\Programs\opencode\opencode.exe",
            "opencode",
            "opencode.cmd"
        },
        ["chrome"] = new[]
        {
            @"%PROGRAMFILES%\Google\Chrome\Application\chrome.exe",
            @"%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe",
            @"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
            "chrome"
        },
        ["notepad"] = new[]
        {
            @"%SYSTEMROOT%\System32\notepad.exe",
            "notepad"
        }
    };

    public static async Task<LaunchResult> LaunchAsync(string name, int waitSeconds)
    {
        if (string.IsNullOrWhiteSpace(name))
            return new LaunchResult(false, name ?? string.Empty, null, null, null, null, null, "The app name is empty.");

        var requested = name.Trim();
        var timeout = TimeSpan.FromSeconds(Math.Clamp(waitSeconds, 1, 120));
        var candidates = BuildCandidates(requested);
        var failures = new List<string>();

        foreach (var candidate in candidates)
        {
            Process? process;

            try
            {
                process = Process.Start(new ProcessStartInfo
                {
                    FileName = candidate,
                    UseShellExecute = true
                });
            }
            catch (Win32Exception ex)
            {
                failures.Add($"{candidate} -> {ex.Message}");
                continue;
            }
            catch (Exception ex)
            {
                failures.Add($"{candidate} -> {ex.Message}");
                continue;
            }

            var processId = TryGetProcessId(process);
            var processNameHint = Path.GetFileNameWithoutExtension(candidate);
            var window = await WaitForWindowAsync(processId, processNameHint, timeout);

            return new LaunchResult(
                Ok: true,
                Requested: requested,
                Command: candidate,
                ProcessId: processId,
                WindowTitle: window?.Title,
                WindowHandle: window?.Handle,
                Note: window is null
                    ? "The process started but no visible window showed up in time. Call list_windows in a few seconds."
                    : null,
                Error: null);
        }

        return new LaunchResult(
            false,
            requested,
            null,
            null,
            null,
            null,
            null,
            $"Could not start '{requested}'. Tried: {string.Join(" | ", failures)}. Give the full path to the .exe if the app is not in the known list.");
    }

    private static IReadOnlyList<string> BuildCandidates(string name)
    {
        if (File.Exists(name))
            return new[] { name };

        var candidates = new List<string>();
        var key = Path.GetFileNameWithoutExtension(name);

        if (KnownApps.TryGetValue(key, out var known))
        {
            foreach (var entry in known)
            {
                var expanded = Environment.ExpandEnvironmentVariables(entry);

                // A leftover %VAR% means that environment variable is not set on this machine.
                if (expanded.Contains('%')) continue;

                candidates.Add(expanded);
            }
        }

        candidates.Add(name);
        return candidates.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static async Task<WindowInfo?> WaitForWindowAsync(int? processId, string processNameHint, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        var hint = string.IsNullOrWhiteSpace(processNameHint) ? null : Path.GetFileNameWithoutExtension(processNameHint);

        while (DateTime.UtcNow < deadline)
        {
            if (processId is int id)
            {
                var byProcess = WindowManager.FindByProcess(id);
                if (byProcess is not null) return byProcess;
            }

            if (hint is not null)
            {
                var byName = WindowManager.FindByProcessName(hint);
                if (byName is not null) return byName;
            }

            await Task.Delay(250);
        }

        return null;
    }

    private static int? TryGetProcessId(Process? process)
    {
        if (process is null) return null;

        try
        {
            return process.Id;
        }
        catch
        {
            return null;
        }
    }
}
