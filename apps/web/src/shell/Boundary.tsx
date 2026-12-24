import { Component, type ReactNode } from "react";
import { Button } from "../ui";

type BoundaryProps = {
  /** What breaks when this does, as it starts the sentence. */
  what: string;
  children: ReactNode;
};
type BoundaryState = { state: "fine" | "broken" | "outdated" };

/** A new release takes the old one's files away, so a page that was open can't fetch them any more. */
const OUTDATED = /module script|dynamically imported module|importing a module/i;

/**
 * Keeps a failure where it happened. The rest of the app goes on, and his words are on disk with every key
 * he presses, so opening the part again loses nothing. React only offers this as a class.
 */
export class Boundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { state: "fine" };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { state: error instanceof Error && OUTDATED.test(error.message) ? "outdated" : "broken" };
  }

  override render(): ReactNode {
    const { state } = this.state;
    if (state === "fine") return this.props.children;
    const again = () => (state === "outdated" ? location.reload() : this.setState({ state: "fine" }));
    return (
      <div className="broken" role="alert">
        <p>{this.props.what} tripped over a cable. Your words are safe.</p>
        <Button onClick={again}>Open it again</Button>
      </div>
    );
  }
}
