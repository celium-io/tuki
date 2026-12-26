import { useHost } from "../host/host";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { HostResources, ResourceReading } from "@tuki/protocol";

type Sample = { time: number; value: HostResources };
export function useReadings(threadId: string, root: string, offline: boolean) {
  const host = useHost();
  const [samples, setSamples] = useState<Sample[]>([]);
  useEffect(() => {
    if (offline) {
      setSamples([]);
      return;
    }
    let stopped = false;
    let timer: number;
    async function poll() {
      if (!document.hidden) {
        try {
          const value = await host.platform.remote.request<HostResources>({
            type: "hostResources",
            root,
            threadId,
          });
          if (!stopped)
            setSamples((history) => [
              ...history.filter((t) => Date.now() - t.time < 300000).slice(-59),
              { time: Date.now(), value },
            ]);
        } catch {
          if (!stopped) setSamples([]);
        }
      }
      if (!stopped) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [host, offline, root, threadId]);
  return samples;
}
const pct = (v: number | null | undefined) => (v == null ? "—" : Math.round(v * 10) / 10 + "%");
const memory = (v?: number) =>
  v === undefined
    ? "—"
    : v < 2 ** 30
      ? Math.round(v / 2 ** 20) + " MiB"
      : (v / 2 ** 30).toFixed(1) + " GiB";
function Values({ reading }: { reading?: ResourceReading }) {
  return (
    <>
      <span>
        CPU <b>{pct(reading?.cpu)}</b>
      </span>
      <span>
        RAM <b>{memory(reading?.memory)}</b>
      </span>
    </>
  );
}
export function ThreadReading({
  reading,
  childrenByTask,
}: {
  reading?: ResourceReading;
  childrenByTask: { id: string; title: string; reading: ResourceReading }[];
}) {
  const total = childrenByTask.reduce<ResourceReading | undefined>(
    (sum, child) =>
      sum
        ? {
            cpu: sum.cpu == null || child.reading.cpu == null ? null : sum.cpu + child.reading.cpu,
            memory: sum.memory + child.reading.memory,
          }
        : child.reading,
    reading,
  );
  return (
    <details className="pa-reading">
      <summary>
        <Values reading={total} />
        <ChevronRight />
      </summary>
      <p>
        {total
          ? "Agent commands run by Tuki and terminals in this viewer. Excludes the agent adapter, external processes and remote CI."
          : "No active terminal that Tuki can attribute to this thread. Unavailable readings are shown as —."}
      </p>
      {!!childrenByTask.length && (
        <>
          {reading && (
            <p>
              Thread <Values reading={reading} />
            </p>
          )}
          {childrenByTask.map((t) => (
            <p key={t.id}>
              {t.title} <Values reading={t.reading} />
            </p>
          ))}
        </>
      )}
    </details>
  );
}
export function ProjectResourcesPanel({ samples }: { samples: Sample[] }) {
  const last = samples.at(-1)?.value;
  return (
    <details className="pa-resources">
      <summary>
        <ChevronRight />
        <strong>Host resources</strong>
        <Values reading={last?.host} />
        <span>
          GPU <b>{pct(last?.gpu)}</b>
        </span>
      </summary>
      <p>
        All processes · {memory(last?.totalMemory)} RAM · {samples.length}{" "}
        {samples.length === 1 ? "sample" : "samples"} in the last 5 minutes. GPU shows the busiest
        supported NVIDIA device.
      </p>
      {(["CPU", "RAM", "GPU"] as const).map((key) => {
        const values = samples.map(({ value: v }) =>
          key === "CPU"
            ? v.host.cpu
            : key === "RAM"
              ? (100 * v.host.memory) / v.totalMemory
              : v.gpu,
        );
        return (
          <div key={key} className="pa-history">
            <span>{key}</span>
            <svg
              viewBox="0 0 600 36"
              preserveAspectRatio="none"
              role="img"
              aria-label={key + " utilization"}
            >
              {values.length === 1 && values[0] != null ? (
                <>
                  <rect
                    x={0}
                    y={15}
                    width={600}
                    height={6}
                    rx={3}
                    fill="currentColor"
                    opacity=".12"
                  />
                  <rect x={0} y={15} width={6 * values[0]} height={6} rx={3} fill="currentColor" />
                </>
              ) : (
                values.map((n, i) => {
                  if (n == null) return null;
                  const x = 2 + i * (596 / (values.length - 1)),
                    y = 34 - n * 0.32,
                    prev = values[i - 1];
                  return (
                    <line
                      key={samples[i]!.time}
                      x1={prev == null ? x - 1 : x - 596 / (values.length - 1)}
                      y1={prev == null ? y : 34 - prev * 0.32}
                      x2={x}
                      y2={y}
                      stroke="currentColor"
                      strokeWidth="2"
                      vectorEffect="non-scaling-stroke"
                    >
                      <title>
                        {new Date(samples[i]!.time).toLocaleTimeString()} · {pct(n)}
                      </title>
                    </line>
                  );
                })
              )}
            </svg>
            <b>{key === "RAM" ? memory(last?.host.memory) : pct(values.at(-1))}</b>
          </div>
        );
      })}
    </details>
  );
}
