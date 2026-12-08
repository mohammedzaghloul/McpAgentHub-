using System.ComponentModel;
using McpAgentHub.Services;
using ModelContextProtocol.Server;

namespace McpAgentHub.Tools;

/// <summary>The persistent task queue kept in %APPDATA%\McpAgentHub\queue.json.</summary>
[McpServerToolType]
public static class QueueTools
{
    [McpServerTool(Name = "queue_add")]
    [Description("Adds a task to the persistent work queue and returns it with its new id. The queue survives restarts, so it works as the agent's long-term to-do list.")]
    public static string QueueAdd(
        [Description("The task text, for example \"open Chrome and search for X\".")] string task)
    {
        try
        {
            var store = QueueStore.Shared;
            var item = store.Add(task);
            var snapshot = store.Snapshot();

            return Json.Ok(new { ok = true, task = item, pending = snapshot.Pending, queueFile = snapshot.FilePath });
        }
        catch (ArgumentException ex)
        {
            return Json.Error(ex.Message);
        }
        catch (Exception ex)
        {
            return Json.Error($"queue_add failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "queue_next")]
    [Description("Takes the first pending task, marks it in_progress and returns it. Returns task null when nothing is pending.")]
    public static string QueueNext()
    {
        try
        {
            var store = QueueStore.Shared;
            var item = store.Next();
            var snapshot = store.Snapshot();

            return Json.Ok(new
            {
                ok = true,
                task = item,
                pending = snapshot.Pending,
                inProgress = snapshot.InProgress,
                note = item is null ? "The queue has no pending task." : null
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"queue_next failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "queue_done")]
    [Description("Marks a task done, stores its result, and returns the next pending task so the agent can keep working without another call.")]
    public static string QueueDone(
        [Description("Id of the task, for example T-0003.")] string id,
        [Description("Short summary of what was done or what came out of it.")] string result = "")
    {
        try
        {
            var store = QueueStore.Shared;
            var outcome = store.Complete(id, result);
            var snapshot = store.Snapshot();

            if (outcome.Completed is null && outcome.Error is not null)
                return Json.Error(outcome.Error);

            return Json.Ok(new
            {
                ok = true,
                completed = outcome.Completed,
                next = outcome.Next,
                pending = snapshot.Pending,
                inProgress = snapshot.InProgress,
                note = outcome.Error
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"queue_done failed: {ex.Message}");
        }
    }

    [McpServerTool(Name = "queue_list", ReadOnly = true)]
    [Description("Lists every task in the queue with status, result and timestamps, plus pending, in_progress and done counts.")]
    public static string QueueList()
    {
        try
        {
            var snapshot = QueueStore.Shared.Snapshot();

            return Json.Ok(new
            {
                ok = true,
                queueFile = snapshot.FilePath,
                total = snapshot.Total,
                pending = snapshot.Pending,
                inProgress = snapshot.InProgress,
                done = snapshot.Done,
                tasks = snapshot.Items
            });
        }
        catch (Exception ex)
        {
            return Json.Error($"queue_list failed: {ex.Message}");
        }
    }
}
