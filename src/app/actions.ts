"use server";

import { APIError } from "better-auth/api";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { parseListingForm, type FieldErrors } from "@/lib/listing-input";
import { closeListing, createListing } from "@/lib/listings";
import { requireUser, safeNext } from "@/lib/session";

export type FormState = { error?: string; fieldErrors?: FieldErrors; values?: Record<string, string> };

function formValues(form: FormData) {
  const values: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string" && k !== "password") values[k] = v;
  return values;
}

const signUpInput = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(60),
  email: z.email("Enter a valid email address."),
  password: z.string().min(8, "Use at least 8 characters for your password.").max(128),
});

export async function signUp(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = signUpInput.safeParse({
    name: form.get("name"),
    email: form.get("email"),
    password: form.get("password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message, values: formValues(form) };
  }
  try {
    await auth.api.signUpEmail({ body: parsed.data, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) {
      const msg = e.body?.code === "USER_ALREADY_EXISTS" || /exist/i.test(e.message)
        ? "An account with that email already exists. Try signing in."
        : e.message;
      return { error: msg, values: formValues(form) };
    }
    throw e;
  }
  redirect(safeNext(form.get("next")));
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  try {
    await auth.api.signInEmail({ body: { email, password }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) {
      return { error: "That email and password don't match.", values: formValues(form) };
    }
    throw e;
  }
  redirect(safeNext(form.get("next")));
}

export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/");
}

export async function postListing(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireUser("/post");
  const parsed = parseListingForm(form);
  if (!parsed.ok) {
    return { error: "Check the highlighted fields.", fieldErrors: parsed.errors, values: formValues(form) };
  }
  const id = await createListing(me.id, parsed.data);
  revalidatePath("/");
  redirect(`/listings/${id}?posted=1`);
}

export async function takeDownListing(form: FormData) {
  const me = await requireUser("/my-listings");
  await closeListing(String(form.get("id")), me.id);
  revalidatePath("/");
  revalidatePath("/my-listings");
}
