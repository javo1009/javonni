"use client";

import { useState, useTransition } from "react";
import { createAccountAction } from "@/app/actions/admin";
import {
  Banner,
  Button,
  Field,
  FormError,
  Input,
} from "@/components/ui";
import { CopyButton } from "./copy-button";
import { PasswordField } from "./password-field";

type Created = { email: string; password: string };

export function CreateAccountForm() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setCreated(null);
    start(async () => {
      const r = await createAccountAction({ name, email, password });
      if (!r.ok) return setError(r.error);
      setCreated({ email: r.data.email, password });
      setName("");
      setEmail("");
      setPassword("");
    });
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={submit}
        className="space-y-4"
        aria-label="Create an administrator"
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.5fr] sm:max-lg:[&>*:last-child]:col-span-2 [&>*]:min-w-0">
          <Field label="Full name" htmlFor="new-name">
            <Input
              id="new-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              required
              minLength={2}
              maxLength={80}
            />
          </Field>
          <Field label="Email" htmlFor="new-email">
            <Input
              id="new-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="off"
              required
              maxLength={254}
            />
          </Field>
          <PasswordField
            id="new-password"
            value={password}
            onChange={setPassword}
          />
        </div>
        <FormError message={error} />
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Creating…" : "Create administrator"}
        </Button>
      </form>
      <div aria-live="polite">
        {created && (
          <Banner
            tone="good"
            title={`Created an administrator account for ${created.email}`}
          >
            <div className="mt-1.5 space-y-2">
              <p>
                Give them this temporary password through a private channel. It
                is not stored in readable form and can&apos;t be shown again.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code
                  className="break-all rounded bg-surface px-2 py-1 font-mono text-sm text-ink"
                  data-testid="created-password"
                >
                  {created.password}
                </code>
                <CopyButton
                  value={created.password}
                  label="Copy the temporary password"
                />
              </div>
            </div>
          </Banner>
        )}
      </div>
    </div>
  );
}
