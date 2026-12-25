import { useRef } from "react";
import { ProjectorMark } from "../art";
import { setTheme, themes, useTheme } from "../theme/theme";
import { MenuButton, useMedia } from "../ui";
import { BareButton } from "../ui/Button";
import { Ellipsis, Search } from "../ui/icons";
import { runCommand } from "./commands";
import { pages } from "./rooms";
import { go, usePlace } from "./router";

/** Icons until hovered. It opens over the page, so nothing reflows. */
export function Rail() {
  const place = usePlace();
  const rail = useRef<HTMLElement>(null);
  const page = place.kind === "page" ? place.page : "projects";
  const lit = pages.find(({ id }) => id === page)?.under ?? page;
  return (
    <nav
      className="rail"
      ref={rail}
      aria-label="Studio"
      // Having chosen, the director wants the page and not the rail. It opens again on the next visit.
      onClick={() => rail.current?.setAttribute("data-shut", "")}
      onPointerLeave={() => rail.current?.removeAttribute("data-shut")}
    >
      <div className="rail-back" aria-hidden="true" />
      {pages.filter(({ under, isAside }) => !under && !isAside).map(({ id, label, icon: Icon }) => (
        <a
          key={id}
          href={id === "home" ? "/" : `/${id}`}
          className="rail-item"
          aria-current={lit === id ? "page" : undefined}
          // A pressed link should not hold the rail open.
          onClick={(event) => event.detail > 0 && event.currentTarget.blur()}
        >
          <span className="rail-icon">
            {id === "home" ? (
              <span className="rail-mark">
                <ProjectorMark size={36} />
              </span>
            ) : (
              <Icon />
            )}
          </span>
          <span className="rail-label">{label}</span>
        </a>
      ))}
      <BareButton type="button" className="rail-item" onClick={() => runCommand("palette")}>
        <span className="rail-icon">
          <Search />
        </span>
        <span className="rail-label">Find anything</span>
      </BareButton>
      <div className="rail-end">
        <StudioMenu />
      </div>
    </nav>
  );
}

function StudioMenu() {
  const theme = useTheme();
  const phone = useMedia("(max-width: 640px)");
  const keys = { id: "keys", label: "Keyboard shortcuts", keys: "?", divide: true, onSelect: () => runCommand("keys") };
  return (
    <MenuButton
      label="Settings, theme and keys"
      icon={<Ellipsis />}
      side={phone ? "top" : "right"}
      align="end"
      items={[
        ...pages.filter(({ isAside }) => isAside).map(({ id, label }) => ({ id, label, onSelect: () => go(`/${id}`) })),
        ...themes.map(({ id, label }, index) => ({ id, label, checked: id === theme, divide: index === 0, onSelect: () => setTheme(id) })),
        ...(phone ? [] : [keys]),
      ]}
    />
  );
}
