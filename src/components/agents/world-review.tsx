"use client";

import { useState, useTransition } from "react";
import { confirmCorrection } from "@/app/actions/world";
import { Dialog } from "@/components/admin/dialog";
import { Button, Field, FormError, Input, Textarea } from "@/components/ui";
import { lessonDraft, type WorldSnapshot } from "@/domain/agents/world";

export type ReviewTask = WorldSnapshot["detail"]["tasks"][number];

export function ReviewAnswer({ task, onSaved }: { task: ReviewTask; onSaved: () => void }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Review answer</Button>
      <Dialog
        title="Review answer"
        description="Only confirm an incorrect answer. Each task counts once. Closed daily reviews stay unchanged."
        open={open}
        onClose={() => setOpen(false)}
      >
        <CorrectionForm task={task} onSaved={() => { setOpen(false); onSaved(); }} />
      </Dialog>
    </>
  );
}

function CorrectionForm({ task, onSaved }: { task: ReviewTask; onSaved: () => void }) {
  const [situation, setSituation] = useState("");
  const [correction, setCorrection] = useState("");
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ready = situation.trim().length >= 5 && correction.trim().length >= 5;
  const preview = ready ? lessonDraft(situation.trim(), correction.trim()) : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending || !ready || !approved) return;
    setError(undefined);
    start(async () => {
      try {
        const result = await confirmCorrection({ taskId: task.id, situation, correction, approved });
        if (!result.ok) setError(result.error);
        else onSaved();
      } catch {
        setError("Could not verify the correction. Check the task before retrying.");
      }
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4 text-sm">
      <p className="max-h-32 overflow-auto rounded-lg bg-surface-2 p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {task.answer}
      </p>
      <p className="text-ink-2">Describe a general rule in your own words. All agents will receive the lesson.</p>
      <Field label="Situation" htmlFor="situation">
        <Input id="situation" placeholder="Comparing sources of different ages" required disabled={pending}
          value={situation} minLength={5} maxLength={160}
          onChange={(e) => { setSituation(e.target.value); setApproved(false); }} />
      </Field>
      <Field label="Correction" htmlFor="correction">
        <Textarea id="correction" placeholder="Check publication dates before citing a source." required disabled={pending}
          value={correction} minLength={5} maxLength={240}
          onChange={(e) => { setCorrection(e.target.value); setApproved(false); }} />
      </Field>
      {preview && (
        <div className="rounded-lg bg-brand-soft/50 p-3 [overflow-wrap:anywhere]">
          <h3 className="font-semibold text-brand">Lesson preview</h3>
          <p>{preview.content}</p>
          <h3 className="mt-2 font-semibold text-brand">Academy question</h3>
          <p>{preview.question}</p>
        </div>
      )}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand" required
          disabled={!ready || pending} checked={approved} onChange={(e) => setApproved(e.target.checked)} />
        I approve this lesson. It contains no personal information, secrets or raw conversation text.
      </label>
      <FormError message={error} />
      <Button disabled={!ready || !approved || pending} type="submit">{pending ? "Sharing…" : "Confirm & share"}</Button>
    </form>
  );
}
