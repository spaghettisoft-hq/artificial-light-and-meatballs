import "../production.css";
import { EmptyQueue } from "../../art";
import { pictureOf } from "../../projects/film-facts";
import { type EntityOf, priceAt } from "../../protocol";
import { pageHref, projectHref } from "../../shell/router";
import { useKeptScroll } from "../../shell/scroll";
import { type Store, useSelect, useStore } from "../../store";
import { EmptyState } from "../../ui";
import { Mic } from "../../ui/icons";
import { countOf, requestSpot } from "../booking";
import { resume } from "../PriceBar";
import { spendingLine } from "../spending";
import { frameOf, shotTitle, takeInFilm } from "../read";
import { lostJob, stoppers, whyStopped } from "../standing";
import { Gossip, Threading } from "../Threading";
import { Trouble, UnknownTake } from "../Trouble";

type Take = EntityOf<"take">;

const DONE_SHOWN = 12;

/** Everything being made, for every film: what needs him, what is running, what waits its turn, and what just landed. */
export default function Queue() {
  const store = useStore();
  const scroll = useKeptScroll("queue");
  const stopped = useSelect((each) => stoppers(each)[0]);
  const asked = useSelect((each) => each.list("approval").filter(({ data, projectId }) => data.status === "requested" && projectId));
  const lost = useSelect((each) => each.list("take").filter((take) => lostJob(each, take)));
  const lostTakeJobs = useSelect((each) => lost.map((take) => lostJob(each, take)));
  const waiting = useSelect((each) => each.list("take").filter((take) => take.data.status === "waiting" && !lostJob(each, take)));
  const done = useSelect((each) =>
    each
      .list("take")
      .filter((take) => take.data.jobId && take.data.status !== "waiting" && !lostJob(each, take))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, DONE_SHOWN),
  );
  const jobs = useSelect((each) => waiting.map((take) => each.get("job", take.data.jobId)));
  const spent = useSelect(spendingLine);
  const withJob = waiting.map((take, index) => ({ take, job: jobs[index] }));
  const lines = useSelect((each) => each.list("job").filter(({ data }) => data.type === "generate" && data.input.beatId && (data.status === "queued" || data.status === "running" || data.paid?.state === "unknown")));
  const running = withJob.filter(({ job }) => job?.data.status === "running");
  const next = withJob.filter((one) => !running.includes(one));
  const [lostLines, runningLines, nextLines] = [lines.filter(isLost), lines.filter(({ data }) => data.status === "running"), lines.filter(({ data }) => data.status === "queued")];
  const needs = lostLines.length + lost.length + asked.length + (stopped ? 1 : 0);

  if (needs + waiting.length + lines.length + done.length === 0) {
    return (
      <EmptyState
        art={<EmptyQueue size="100%" />}
        line="Nothing is being shot. The projector has clocked off."
        action={
          <a className="button button-plain" href="/projects">
            Choose a film
          </a>
        }
      />
    );
  }
  return (
    <div className="page queue" ref={scroll}>
      <header>
        <h1>Queue</h1>
        {spent && <p className="data">{spent}</p>}
      </header>
      {needs > 0 && (
        <section aria-label="Needs you">
          <h2>Needs you</h2>
          {stopped && <Trouble tone="attention" words={whyStopped(stopped)} action="Resume" spends="Lets paid work go on" onAct={() => void resume(store, stopped.data.paid?.provider ?? "")} />}
          <ul>
            {asked.map(({ id, projectId, data }) => (
              <li key={id}>
                <a className="queue-row" href={projectHref(projectId ?? "", { ...(data.shotIds[0] && { shot: data.shotIds[0] }), open: requestSpot(id) }, "production")}>
                  <FirstFrame shotId={data.shotIds[0]} />
                  <span className="queue-text">
                    <strong>
                      Approve up to {priceAt(data.provider, data.capCenticredits)} for {countOf(data.shotIds.length, data.beatIds?.length ?? 0)}
                    </strong>
                    <span>{data.reason}</span>
                  </span>
                </a>
              </li>
            ))}
            {lost.map((take, index) => {
              const job = lostTakeJobs[index];
              return (
                <li key={take.id}>
                  <Row take={take} news="Lost track of this one" />
                  {job && <UnknownTake job={job} />}
                </li>
              );
            })}
            {lostLines.map((job) => (
              <li key={job.id}>
                <LineRow job={job} />
                <UnknownTake job={job} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <Section label="Running" list={[...runningLines.map((job) => <LineRow key={job.id} job={job} />), ...running.map(({ take, job }) => <Row key={take.id} take={take} news={job?.data.progress?.message ?? "Starting"} progress={job?.data.progress?.fraction} isRunning />)]} />
      <Section label="Next" list={[...nextLines.map((job) => <LineRow key={job.id} job={job} />), ...next.map(({ take }) => <Row key={take.id} take={take} news="Waiting its turn" />)]} />
      <Section label="Done" list={done.map((take) => <Row key={take.id} take={take} news={newsOf(store, take)} />)} />
    </div>
  );
}

const isLost = ({ data }: EntityOf<"job">): boolean => data.paid?.state === "unknown";

/** A line being recorded. It has words where a take has a picture. */
function LineRow({ job }: { job: EntityOf<"job"> }) {
  const { beatId, line } = job.data.input;
  const place = useSelect((store) => ({ film: store.get("project", job.projectId)?.data.title ?? "", scene: store.get("beat", String(beatId))?.data.sceneId ?? "" }));
  const news = isLost(job) ? "Lost track of this one" : job.data.status === "running" ? (job.data.progress?.message ?? "Starting") : "Waiting its turn";
  return (
    <a className="queue-row" href={projectHref(job.projectId ?? "", { scene: place.scene }, "production")}>
      <span className="shot-picture queue-line">
        <Mic aria-hidden="true" />
      </span>
      <span className="queue-text">
        <strong>{String(line)}</strong>
        <span>{place.film}, a voice</span>
      </span>
      <span className="queue-news">{news}</span>
    </a>
  );
}

function FirstFrame({ shotId }: { shotId: string | undefined }) {
  const picture = useSelect((store) => {
    const shot = store.get("shot", shotId);
    return shot ? pictureOf(store, frameOf(store, shot)?.id) : null;
  });
  return <span className="shot-picture">{picture && <img src={picture} alt="" />}</span>;
}

function newsOf(store: Store, take: Take): string {
  const { status, reason, shotId } = take.data;
  if (status === "failed") return reason ?? "It didn’t work out";
  if (status === "rejected") return "Turned down";
  const shot = store.get("shot", shotId);
  return shot && takeInFilm(store, shot)?.id === take.id ? "In the film" : "Ready";
}

function Section({ label, list }: { label: string; list: React.ReactElement[] }) {
  if (list.length === 0) return null;
  return (
    <section aria-label={label}>
      <h2>{label}</h2>
      <ul>
        {list.map((row) => (
          <li key={row.key}>{row}</li>
        ))}
      </ul>
    </section>
  );
}

function Row({ take, news, progress, isRunning = false }: { take: Take; news: string; progress?: number | undefined; isRunning?: boolean }) {
  const facts = useSelect((store) => {
    const shot = store.get("shot", take.data.shotId);
    const scene = store.get("scene", shot?.data.sceneId);
    return {
      film: store.get("project", take.projectId)?.data.title ?? "",
      // The shot may be deleted. The take is still his, and the library has it.
      title: shot ? shotTitle(store, shot) : take.data.recipe.prompt.split(/[.\n]/)[0] || "A shot that is gone",
      href: shot || !take.data.assetId ? projectHref(take.projectId ?? "", { shot: take.data.shotId }, "production") : pageHref("library", take.data.assetId),
      picture: pictureOf(store, take.data.assetId ?? scene?.data.frameAssetId),
    };
  });
  return (
    <a className="queue-row" href={facts.href}>
      <span className="shot-picture">
        {facts.picture && <img src={facts.picture} alt="" />}
        {isRunning && <Threading running={{ type: "running", take, job: undefined, fraction: progress, message: news, isQueued: false }} size={82} />}
      </span>
      <span className="queue-text">
        <strong>{facts.title}</strong>
        <span>
          {facts.film}, take {take.data.number}
        </span>
      </span>
      <span className="queue-news">
        {news}
        {isRunning && <Gossip id={take.id} />}
      </span>
    </a>
  );
}
