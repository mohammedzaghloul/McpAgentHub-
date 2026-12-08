namespace McpAgentHub.Models;

public static class QueueStatus
{
    public const string Pending = "pending";
    public const string InProgress = "in_progress";
    public const string Done = "done";
}

/// <summary>One task in the persistent queue.</summary>
public sealed class QueueItem
{
    public string Id { get; set; } = string.Empty;
    public string Task { get; set; } = string.Empty;
    public string Status { get; set; } = QueueStatus.Pending;
    public string? Result { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
}

/// <summary>Shape of queue.json on disk.</summary>
internal sealed class QueueDocument
{
    public int Version { get; set; } = 1;
    public int NextNumber { get; set; } = 1;
    public List<QueueItem> Items { get; set; } = new();
}

public sealed record QueueSnapshot(
    string FilePath,
    int Total,
    int Pending,
    int InProgress,
    int Done,
    IReadOnlyList<QueueItem> Items);
