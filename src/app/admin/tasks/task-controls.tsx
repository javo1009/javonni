"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { createAssignmentAction, updateAssignmentAction } from "@/app/actions/assignments";
import { Button, ButtonLink, Card, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { ASSIGNMENT_LIMIT, type AssignmentStatus } from "@/domain/agents/research";
import type { AssignmentCommand } from "@/services/agents/assignments";

const priorities = (
  <>
    <option value="3">High</option>
    <option value="2">Normal</option>
    <option value="1">Low</option>
  </>
);

export function NewTask() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    setError(undefined);
    start(async () => {
      const result = await createAssignmentAction({
        title: String(data.get("title")),
        instructions: String(data.get("instructions")),
        criteria: String(data.get("criteria")),
        referenceText: String(data.get("referenceText")),
        repository: String(data.get("repository")),
        priority: Number(data.get("priority")),
        status: data.get("status") === "queued" ? "queued" : "backlog",
      });
      if (!result.ok) return setError(result.error);
      router.replace("/admin/tasks?q=" + result.data.id);
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-5 pb-10 lg:grid-cols-2">
      <Card className="space-y-4 p-5">
        <h2 className="text-lg font-semibold">Research brief</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <Field label="Title" htmlFor="title">
            <Input id="title" name="title" required maxLength={120} />
          </Field>
          <Field label="Priority" htmlFor="priority">
            <Select id="priority" name="priority" defaultValue="2">
              {priorities}
            </Select>
          </Field>
        </div>
        <Field label="Instructions" htmlFor="instructions">
          <Textarea
            id="instructions"
            name="instructions"
            required
            rows={5}
            maxLength={4000}
            placeholder="What decision should this research support?"
          />
        </Field>
        <Field label="Acceptance criteria" htmlFor="criteria">
          <Textarea
            id="criteria"
            name="criteria"
            required
            maxLength={2000}
            placeholder="Which findings and supporting evidence do you need?"
          />
        </Field>
      </Card>
      <Card className="space-y-4 p-5">
        <h2 className="text-lg font-semibold">Sources</h2>
        <p className="text-sm text-ink-2">
          Provide one or both sources. Omit secrets and personal data. The worker sends the brief and source
          material to the model.
        </p>
        <Field label="Reference text" htmlFor="referenceText">
          <Textarea
            id="referenceText"
            name="referenceText"
            rows={8}
            maxLength={12000}
            placeholder="Paste up to 12,000 characters."
          />
        </Field>
        <Field label="GitHub repository" htmlFor="repository" hint="The worker reads the public README only.">
          <Input id="repository" name="repository" maxLength={140} placeholder="owner/repo" />
        </Field>
      </Card>
      <div className="space-y-3 lg:col-span-2">
        <FormError message={error} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-sm text-ink-2">
            Only queued tasks start automatically. Each task allows {ASSIGNMENT_LIMIT} calls including retries and
            revisions.
          </p>
          <Button variant="secondary" name="status" value="backlog" disabled={pending}>
            Save to backlog
          </Button>
          <Button name="status" value="queued" disabled={pending}>
            Queue task
          </Button>
        </div>
      </div>
    </form>
  );
}

type ControlProps = {
  id: string;
  status: AssignmentStatus;
  priority: number;
  reportId?: string;
  used: number;
};

export function TaskControls({ id, status, priority, reportId, used }: ControlProps) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState("");
  const exhausted = used >= ASSIGNMENT_LIMIT;

  function run(command: AssignmentCommand) {
    setError(undefined);
    start(async () => {
      const result = await updateAssignmentAction(id, command);
      if (!result.ok) setError(result.error);
    });
  }

  return (
    <div className="space-y-4">
      {["backlog", "queued", "failed"].includes(status) && (
        <Field label="Priority" htmlFor="priority">
          <Select
            id="priority"
            value={priority}
            disabled={pending}
            onChange={(e) => run({ action: "priority", priority: Number(e.target.value) })}
          >
            {priorities}
          </Select>
        </Field>
      )}
      {reportId && (
        <ButtonLink href={"/admin/reports?q=" + id} variant="secondary">
          View report
        </ButtonLink>
      )}
      {status === "review" && reportId && (
        <div className="space-y-3 border-t border-border pt-4">
          <Button disabled={pending} onClick={() => run({ action: "approve", reportId })}>
            Approve
          </Button>
          {!exhausted && (
            <>
              <Field label="Revision notes" htmlFor="feedback" hint="Requesting changes queues another pass.">
                <Textarea
                  id="feedback"
                  value={feedback}
                  maxLength={2000}
                  onChange={(e) => setFeedback(e.target.value)}
                />
              </Field>
              <Button
                variant="secondary"
                disabled={pending || !feedback.trim()}
                onClick={() => run({ action: "revise", reportId, feedback })}
              >
                Request revision
              </Button>
            </>
          )}
        </div>
      )}
      {exhausted && (status === "review" || status === "failed") && (
        <p className="text-sm text-warn">Call limit reached. Create a new task to continue research.</p>
      )}
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        {status === "backlog" && (
          <Button disabled={pending} onClick={() => run({ action: "queue" })}>
            Queue
          </Button>
        )}
        {status === "failed" && !exhausted && (
          <Button disabled={pending} onClick={() => run({ action: "retry" })}>
            Retry
          </Button>
        )}
        {status !== "cancelled" && status !== "completed" && (
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm("Cancel this task? It cannot be restarted. Calls already in progress may finish.")
              )
                run({ action: "cancel" });
            }}
          >
            Cancel task
          </Button>
        )}
      </div>
    </div>
  );
}
