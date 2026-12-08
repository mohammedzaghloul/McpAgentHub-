using System.Runtime.InteropServices;

namespace McpAgentHub.Native;

/// <summary>
/// Fallback keyboard input built on SendInput. Used only when UI Automation cannot
/// set a value directly (Electron apps, custom-drawn controls, games).
/// </summary>
internal static class InputSimulator
{
    private const ushort VkBack = 0x08;
    private const ushort VkTab = 0x09;
    private const ushort VkReturn = 0x0D;
    private const ushort VkShift = 0x10;
    private const ushort VkControl = 0x11;
    private const ushort VkMenu = 0x12;
    private const ushort VkEscape = 0x1B;
    private const ushort VkSpace = 0x20;
    private const ushort VkPrior = 0x21;
    private const ushort VkNext = 0x22;
    private const ushort VkEnd = 0x23;
    private const ushort VkHome = 0x24;
    private const ushort VkLeft = 0x25;
    private const ushort VkUp = 0x26;
    private const ushort VkRight = 0x27;
    private const ushort VkDown = 0x28;
    private const ushort VkInsert = 0x2D;
    private const ushort VkDelete = 0x2E;
    private const ushort VkLWin = 0x5B;
    private const ushort VkF1 = 0x70;

    private static readonly Dictionary<string, ushort> NamedKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        ["ENTER"] = VkReturn,
        ["RETURN"] = VkReturn,
        ["TAB"] = VkTab,
        ["ESC"] = VkEscape,
        ["ESCAPE"] = VkEscape,
        ["SPACE"] = VkSpace,
        ["BACKSPACE"] = VkBack,
        ["BKSP"] = VkBack,
        ["DELETE"] = VkDelete,
        ["DEL"] = VkDelete,
        ["INSERT"] = VkInsert,
        ["INS"] = VkInsert,
        ["HOME"] = VkHome,
        ["END"] = VkEnd,
        ["PAGEUP"] = VkPrior,
        ["PGUP"] = VkPrior,
        ["PAGEDOWN"] = VkNext,
        ["PGDN"] = VkNext,
        ["UP"] = VkUp,
        ["DOWN"] = VkDown,
        ["LEFT"] = VkLeft,
        ["RIGHT"] = VkRight,
        ["WIN"] = VkLWin,
        ["LWIN"] = VkLWin,
        ["WINDOWS"] = VkLWin,
        ["CTRL"] = VkControl,
        ["CONTROL"] = VkControl,
        ["SHIFT"] = VkShift,
        ["ALT"] = VkMenu
    };

    private static readonly HashSet<string> ModifierNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CTRL", "CONTROL", "SHIFT", "ALT", "WIN", "LWIN", "WINDOWS"
    };

    private static readonly HashSet<ushort> ExtendedKeys = new()
    {
        VkPrior, VkNext, VkEnd, VkHome, VkLeft, VkUp, VkRight, VkDown, VkInsert, VkDelete, VkLWin
    };

    /// <summary>Types text as Unicode keystrokes. Newlines become ENTER, tabs become TAB.</summary>
    internal static void TypeText(string text)
    {
        var inputs = new List<NativeMethods.INPUT>(text.Length * 2 + 4);

        foreach (var character in text)
        {
            switch (character)
            {
                case '\r':
                    continue;
                case '\n':
                    AddVirtualKey(inputs, VkReturn, keyUp: false);
                    AddVirtualKey(inputs, VkReturn, keyUp: true);
                    break;
                case '\t':
                    AddVirtualKey(inputs, VkTab, keyUp: false);
                    AddVirtualKey(inputs, VkTab, keyUp: true);
                    break;
                default:
                    AddUnicode(inputs, character, keyUp: false);
                    AddUnicode(inputs, character, keyUp: true);
                    break;
            }
        }

        Send(inputs);
    }

    /// <summary>Sends combinations such as "CTRL+S" or "CTRL+A DELETE".</summary>
    internal static void SendKeySequence(string keys)
    {
        var combinations = keys.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (combinations.Length == 0)
            throw new ArgumentException("No keys were given.");

        var inputs = new List<NativeMethods.INPUT>(combinations.Length * 8);

        foreach (var combination in combinations)
        {
            var tokens = combination.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (tokens.Length == 0) continue;

            var modifiers = new List<ushort>();
            var mainKeys = new List<ushort>();

            foreach (var token in tokens)
            {
                var virtualKey = ResolveVirtualKey(token);
                if (tokens.Length > 1 && ModifierNames.Contains(token))
                    modifiers.Add(virtualKey);
                else
                    mainKeys.Add(virtualKey);
            }

            foreach (var modifier in modifiers)
                AddVirtualKey(inputs, modifier, keyUp: false);

            foreach (var key in mainKeys)
            {
                AddVirtualKey(inputs, key, keyUp: false);
                AddVirtualKey(inputs, key, keyUp: true);
            }

            for (var index = modifiers.Count - 1; index >= 0; index--)
                AddVirtualKey(inputs, modifiers[index], keyUp: true);
        }

        Send(inputs);
    }

    private static ushort ResolveVirtualKey(string token)
    {
        if (NamedKeys.TryGetValue(token, out var named))
            return named;

        if (token.Length == 1)
        {
            var character = char.ToUpperInvariant(token[0]);
            if ((character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9'))
                return (ushort)character;
        }

        if ((token[0] == 'F' || token[0] == 'f') && int.TryParse(token.AsSpan(1), out var number) && number >= 1 && number <= 24)
            return (ushort)(VkF1 + number - 1);

        throw new ArgumentException(
            $"Unknown key '{token}'. Supported keys: A-Z, 0-9, F1-F24, ENTER, TAB, ESC, SPACE, BACKSPACE, DELETE, INSERT, HOME, END, PAGEUP, PAGEDOWN, UP, DOWN, LEFT, RIGHT and the modifiers CTRL, SHIFT, ALT, WIN.");
    }

    private static void AddVirtualKey(List<NativeMethods.INPUT> inputs, ushort virtualKey, bool keyUp)
    {
        var flags = keyUp ? NativeMethods.KeyEventKeyUp : 0u;
        if (ExtendedKeys.Contains(virtualKey))
            flags |= NativeMethods.KeyEventExtendedKey;

        inputs.Add(new NativeMethods.INPUT
        {
            type = NativeMethods.InputKeyboard,
            data = new NativeMethods.InputUnion
            {
                keyboard = new NativeMethods.KEYBDINPUT
                {
                    wVk = virtualKey,
                    wScan = 0,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero
                }
            }
        });
    }

    private static void AddUnicode(List<NativeMethods.INPUT> inputs, char character, bool keyUp)
    {
        var flags = NativeMethods.KeyEventUnicode | (keyUp ? NativeMethods.KeyEventKeyUp : 0u);

        inputs.Add(new NativeMethods.INPUT
        {
            type = NativeMethods.InputKeyboard,
            data = new NativeMethods.InputUnion
            {
                keyboard = new NativeMethods.KEYBDINPUT
                {
                    wVk = 0,
                    wScan = character,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero
                }
            }
        });
    }

    private static void Send(List<NativeMethods.INPUT> inputs)
    {
        if (inputs.Count == 0) return;

        var buffer = inputs.ToArray();
        var size = Marshal.SizeOf<NativeMethods.INPUT>();
        var sent = NativeMethods.SendInput((uint)buffer.Length, buffer, size);

        if (sent != buffer.Length)
        {
            var error = Marshal.GetLastWin32Error();
            throw new InvalidOperationException(
                $"Windows accepted only {sent} of {buffer.Length} input events (Win32 error {error}). If the target app runs as administrator, start McpAgentHub as administrator too.");
        }
    }
}
