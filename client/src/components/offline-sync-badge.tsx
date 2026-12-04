import { useEffect, useState } from "react";
import { CloudOff, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import {
  discardQueued,
  flushOfflineQueue,
  retryQueued,
  useOfflineQueue,
  useOfflineSync,
} from "@/lib/offline-sync";
import { formatDateWithYear } from "@/lib/format-date";

function useOnline() {
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

// 頁首的離線狀態：離線、或有記錄等著同步時才出現。點開看待同步清單，可手動同步、
// 失敗的記錄可以重試或捨棄（不會自動丟掉）。也負責掛上自動同步（useOfflineSync）。
export function OfflineSyncBadge() {
  const { toast } = useToast();
  const queue = useOfflineQueue();
  const online = useOnline();
  const [syncing, setSyncing] = useState(false);

  useOfflineSync((result) => {
    if (result.sent > 0) toast({ title: "已同步", description: `${result.sent} 筆離線記錄已寫入` });
    if (result.failed > 0)
      toast({ title: "有記錄同步失敗", description: `${result.failed} 筆被伺服器拒收，請在頁首的待同步清單查看`, variant: "destructive" });
  });

  const pending = queue.filter((q) => !q.failedReason);
  const failed = queue.filter((q) => q.failedReason);
  if (online && queue.length === 0) return null;

  const syncNow = async () => {
    setSyncing(true);
    try {
      const result = await flushOfflineQueue();
      if (result?.stoppedEarly) toast({ title: "還連不上伺服器", description: "記錄仍保存在這台裝置，稍後會自動再試" });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" data-testid="button-offline-sync">
          <CloudOff className="h-4 w-4" />
          <span className="text-xs">
            {!online && queue.length === 0 ? "離線" : `待同步 ${pending.length}${failed.length ? `・失敗 ${failed.length}` : ""}`}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80" align="end" data-testid="popover-offline-sync">
        <div className="space-y-3">
          <div>
            <p className="font-medium text-sm">{online ? "已連線" : "目前離線"}</p>
            <p className="text-xs text-muted-foreground">
              離線時新增的記錄先存在這台裝置，恢復連線後會自動依序寫入，不會重複。
            </p>
          </div>
          {queue.length === 0 ? (
            <p className="text-xs text-muted-foreground">沒有待同步的記錄</p>
          ) : (
            <ul className="space-y-2 max-h-64 overflow-y-auto">
              {queue.map((q) => (
                <li key={q.id} className="rounded border p-2 text-xs space-y-1" data-testid={`offline-item-${q.id}`}>
                  <div className="flex justify-between gap-2">
                    <span className="font-medium truncate">{q.label}</span>
                    <span className="text-muted-foreground shrink-0">
                      {q.payload.date ? formatDateWithYear(q.payload.date) : formatDateWithYear(q.queuedAt)}
                    </span>
                  </div>
                  {q.failedReason && (
                    <div className="space-y-1">
                      <p className="text-destructive break-all">同步失敗：{q.failedReason}</p>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="h-7" onClick={() => retryQueued(q.id)} data-testid={`button-offline-retry-${q.id}`}>
                          重試
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-destructive"
                          onClick={() => {
                            if (window.confirm(`確定捨棄「${q.label}」這筆記錄？捨棄後無法復原。`)) discardQueued(q.id);
                          }}
                          data-testid={`button-offline-discard-${q.id}`}
                        >
                          <Trash2 className="h-3 w-3 mr-1" />捨棄
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {pending.length > 0 && (
            <Button size="sm" className="w-full" disabled={!online || syncing} onClick={syncNow} data-testid="button-offline-sync-now">
              <RefreshCw className={`h-3.5 w-3.5 mr-1 ${syncing ? "animate-spin" : ""}`} />
              {online ? "立即同步" : "恢復連線後自動同步"}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
