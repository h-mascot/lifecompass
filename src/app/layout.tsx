import "./globals.css";
export const metadata = {
  title: "Life Compass · Private journal",
  description: "Revisit your promises. Write what comes next.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main>
          <h2 className="brand">
            <span>✧</span> Life Compass
          </h2>
          {children}
        </main>
      </body>
    </html>
  );
}
export const dynamic = "force-dynamic";
