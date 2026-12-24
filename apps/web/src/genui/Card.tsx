import "./genui.css";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { useMemo } from "react";
import { safeSpec } from "./catalog";
import { Broken, registry } from "./registry";
import { splitReply } from "./split";

/** One card from what a model wrote. Until all of it is here there is nothing, and what is no card by the end says so. */
export function Card({ spec, isOver }: { spec: Record<string, unknown>; isOver: boolean }) {
  const safe = safeSpec(spec);
  if (!safe) return isOver ? <Broken /> : null;
  return (
    <JSONUIProvider key={JSON.stringify(safe)} registry={registry}>
      <Renderer spec={safe} registry={registry} />
    </JSONUIProvider>
  );
}

/** What he says, with his cards where he put them. */
export function Reply({ text, isOver = true }: { text: string; isOver?: boolean }) {
  const parts = useMemo(() => splitReply(text, isOver), [text, isOver]);
  return parts.map((part, index) => (part.is === "words" ? <p key={index}>{part.text}</p> : <Card key={index} spec={part.spec} isOver={isOver} />));
}

/** Whether there is anything to see of it yet. */
export const isShowing = (reply: string): boolean => splitReply(reply, false).some((part) => (part.is === "words" ? part.text !== "" : safeSpec(part.spec) !== undefined));
export const hasCards = (reply: string): boolean => splitReply(reply).some((part) => part.is === "card");
