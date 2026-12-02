"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { EllipsisIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { withBase } from "@/app/lib/base-path";

/* Equal-lightness hues, so no project's dot outweighs another's, keyed to the
   id: four diagrams all called "Untitled" are otherwise identical at a glance. */
const HUES = [28, 78, 148, 228, 288, 348];
const hueOf = (id: string) => HUES[[...id].reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 7) % HUES.length];

export default function ProjectCard({ projectId, href, name, tableCount, updatedAt, updatedLabel, author, workspace, canDelete = true, preview }: { projectId: string; href: string; name: string; tableCount: number; updatedAt: string; updatedLabel: string; author?: string; workspace?: string; canDelete?: boolean; preview?: ReactNode }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const remove = async () => {
    setConfirming(false);
    const query = workspace ? `?workspace=${encodeURIComponent(workspace)}` : "";
    const response = await fetch(withBase(`/api/projects/${projectId}${query}`), { method: "DELETE" });
    if (response.ok) router.refresh();
    else toast.error("This project could not be deleted.");
  };
  return (
    <article className="project-card" style={{ "--project-hue": hueOf(projectId) } as CSSProperties}>
      {/* The document browser's tile: the diagram's map on its own rounded
          surface, the name and metadata beneath it rather than boxed in with
          it. Rendered upstream and passed in, so the schema it draws from
          never leaves the server. */}
      <div className="project-card-thumb">
        {preview}
      </div>
      <div className="project-card-text">
        <Link href={href} className="project-card-link">
          {name}
        </Link>
        {/* One secondary line, not two at different sizes: the name is the only
            thing on the card that should be read first. The dot carries the
            id's hue, so four diagrams all called "Untitled" still differ. */}
        <p className="project-card-meta">
          <span className="project-card-dot" aria-hidden="true" />
          {tableCount} {tableCount === 1 ? "table" : "tables"}
          <span aria-hidden="true"> · </span>
          {/* When before who: on a narrow tile the line truncates from the
              end, and the date is the part worth keeping. */}
          <span title={author ? `${updatedAt} · ${author}` : updatedAt}>{author ? `${updatedLabel} · ${author}` : updatedLabel}</span>
        </p>
      </div>
      {/* A sibling of the thumbnail, not its child: the thumbnail lifts with a
          transform, which makes it a stacking context, and a button inside it
          could never rise above the card-wide link overlay -- every press on
          it opened the editor. */}
      {canDelete && (
        <DropdownMenuTrigger>
          <Button variant="secondary" size="icon-xs" className="project-card-more" aria-label={`Actions for ${name}`}>
            <EllipsisIcon/>
          </Button>
          <DropdownMenu placement="bottom end" className="w-auto min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem variant="destructive" onAction={() => setConfirming(true)}>
                <Trash2Icon/>
                Delete
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenu>
        </DropdownMenuTrigger>
      )}
      <AlertDialog isOpen={confirming} onOpenChange={setConfirming}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This cannot be undone. The diagram and its saved revisions are removed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setConfirming(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void remove()}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialog>
    </article>
  );
}
