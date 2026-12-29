export class EditConflict extends Error {}

export async function api(path: string, body?: unknown) {
  const response = await fetch(
    "/api/" + path,
    body === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          body: typeof body === "string" ? body : JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (response.status === 401 && location.pathname !== "/auth")
    location.replace("/auth");
  if (response.status === 409) throw new EditConflict(data.error);
  if (!response.ok) throw Error(data.error || "Please try again");
  return data;
}
