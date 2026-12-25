import { sessionCookieName } from "@/lib/auth";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
export default function Home() {
  redirect(cookies().has(sessionCookieName()) ? "/dashboard" : "/auth");
}
