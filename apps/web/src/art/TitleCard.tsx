import { WholeWords } from "../ui";
import "./title-card.css";

type TitleCardProps = {
  title: string;
  /** Shown small above it. The full presenting line belongs to premieres. */
  above?: string;
};

/** What a film with no pictures looks like: its name, in the light. */
export function TitleCard({ title, above }: TitleCardProps) {
  // Longer names set smaller, so a card always reads as a card.
  const size = title.length > 60 ? "small" : title.length > 26 ? "medium" : "large";
  return (
    <div className="title-card" data-size={size}>
      <div className="title-card-beam" />
      <div className="title-card-text">
        {above && <span>{above}</span>}
        <strong>
          <WholeWords>{title}</WholeWords>
        </strong>
      </div>
    </div>
  );
}
