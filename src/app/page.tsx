import { redirect } from "next/navigation";
import { cookies } from "next/headers";
export default function Home() {
  redirect(cookies().has("lc_session") ? "/dashboard" : "/auth");
}
