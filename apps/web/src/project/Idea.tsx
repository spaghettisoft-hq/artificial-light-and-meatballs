import { EditableText } from "../shell/EditableText";

/** What an image or a meme shows until its first room is built: the idea, ready to be written over. */
export function Idea({ projectId }: { projectId: string }) {
  return (
    <div className="project-idea">
      <EditableText kind="project" id={projectId} field="idea" label="The idea" placeholder="Say more about it." multiline />
    </div>
  );
}
