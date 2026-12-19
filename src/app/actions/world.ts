"use server";

import { runAction } from "@/server/action";
import { adminContext } from "@/server/context";
import { approveCorrection } from "@/services/agents/world";

export async function confirmCorrection(input: {
  taskId: string;
  situation: string;
  correction: string;
  approved: boolean;
}) {
  const { actor, db } = await adminContext();
  return runAction(() => approveCorrection(db, actor, input));
}
