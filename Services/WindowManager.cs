using System.Diagnostics;
using McpAgentHub.Native;

namespace McpAgentHub.Services;

public sealed record WindowInfo(long Handle, string Title, string ProcessName, int ProcessId, bool IsForeground);

/// <summary>Enumerating, finding and focusing top-level Windows windows.</summary>
public static class WindowManager
{
    public static IReadOnlyList<WindowInfo> ListWindows()
    {
        var foreground = NativeMethods.GetForegroundWindow();
        var windows = new List<WindowInfo>();

        NativeMethods.EnumWindows((handle, _) =>
        {
            if (!NativeMethods.IsWindowVisible(handle)) return true;

            var title = NativeMethods.GetWindowTitle(handle).Trim();
            if (title.Length == 0) return true;

            NativeMethods.GetWindowThreadProcessId(handle, out var processId);
            windows.Add(new WindowInfo(
                handle.ToInt64(),
                title,
                GetProcessName((int)processId),
                (int)processId,
                handle == foreground));

            return true;
        }, IntPtr.Zero);

        return windows;
    }

    public static WindowInfo? FindByTitle(string titleSubstring)
    {
        if (string.IsNullOrWhiteSpace(titleSubstring)) return null;

        return ListWindows()
            .Where(window => window.Title.Contains(titleSubstring.Trim(), StringComparison.OrdinalIgnoreCase))
            .OrderBy(window => MatchRank(window.Title, titleSubstring.Trim()))
            .ThenByDescending(window => window.IsForeground)
            .FirstOrDefault();
    }

    public static WindowInfo? FindByProcess(int processId) =>
        ListWindows().FirstOrDefault(window => window.ProcessId == processId);

    public static WindowInfo? FindByProcessName(string processName)
    {
        if (string.IsNullOrWhiteSpace(processName)) return null;

        return ListWindows().FirstOrDefault(window =>
            string.Equals(window.ProcessName, processName, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Restores the window if minimized and brings it to the front.</summary>
    public static bool Focus(long handle)
    {
        var windowHandle = new IntPtr(handle);
        if (windowHandle == IntPtr.Zero) return false;

        if (NativeMethods.IsIconic(windowHandle))
            NativeMethods.ShowWindow(windowHandle, NativeMethods.SwRestore);

        if (NativeMethods.SetForegroundWindow(windowHandle)) return true;

        // Windows blocks SetForegroundWindow when the caller does not own the current
        // foreground window. Attaching to that thread lifts the restriction for a moment.
        var targetThread = NativeMethods.GetWindowThreadProcessId(windowHandle, out _);
        var foregroundThread = NativeMethods.GetWindowThreadProcessId(NativeMethods.GetForegroundWindow(), out _);
        var currentThread = NativeMethods.GetCurrentThreadId();
        var attached = false;

        try
        {
            if (foregroundThread != 0 && foregroundThread != currentThread && targetThread != currentThread)
                attached = NativeMethods.AttachThreadInput(currentThread, foregroundThread, true);

            NativeMethods.BringWindowToTop(windowHandle);
            return NativeMethods.SetForegroundWindow(windowHandle);
        }
        finally
        {
            if (attached)
                NativeMethods.AttachThreadInput(currentThread, foregroundThread, false);
        }
    }

    private static int MatchRank(string title, string needle)
    {
        if (title.Equals(needle, StringComparison.OrdinalIgnoreCase)) return 0;
        if (title.StartsWith(needle, StringComparison.OrdinalIgnoreCase)) return 1;
        return 2;
    }

    private static string GetProcessName(int processId)
    {
        try
        {
            using var process = Process.GetProcessById(processId);
            return process.ProcessName;
        }
        catch
        {
            return string.Empty;
        }
    }
}
