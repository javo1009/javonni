"use server";

import { revalidatePath } from "next/cache";
import { runAction } from "@/server/action";
import { adminContext } from "@/server/context";
import {
  createAssignment,
  updateAssignment,
  type AssignmentBrief,
  type AssignmentCommand,
} from "@/services/agents/assignments";

export async function createAssignmentAction(input: AssignmentBrief) {
  const { db, actor } = await adminContext();
  const result = await runAction(() => createAssignment(db, actor, input));
  if (result.ok) revalidatePath("/admin/tasks");
  return result;
}

export async function updateAssignmentAction(id: string, input: AssignmentCommand) {
  const { db, actor } = await adminContext();
  const result = await runAction(() => updateAssignment(db, actor, id, input));
  revalidatePath("/admin/tasks");
  if (result.ok) revalidatePath("/admin/reports");
  return result;
}
