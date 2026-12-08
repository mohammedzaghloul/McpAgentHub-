using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace McpAgentHub;

/// <summary>
/// One place for how tool results are serialized back to the agent.
/// camelCase keys, readable Arabic, and null members left out.
/// </summary>
internal static class Json
{
    internal static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    internal static string Ok(object value) => JsonSerializer.Serialize(value, Options);

    internal static string Error(string message, string? hint = null) =>
        JsonSerializer.Serialize(new { ok = false, error = message, hint }, Options);
}
