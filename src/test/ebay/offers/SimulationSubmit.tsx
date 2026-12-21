"use client";
import { useFormStatus } from "react-dom";

export function SimulationSubmit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending}>{pending ? "Checking test records…" : label}</button>;
}
