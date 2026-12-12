import "@fontsource-variable/archivo/standard.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";
export const metadata = {
  title: "Zaika Corner — Order desk",
  description:
    "Turn WhatsApp messages and phone notes into kitchen tickets in Lucknow.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
