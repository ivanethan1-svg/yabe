import { currentAdmin } from "@/lib/admin";
import { StaffNav } from "./staff-nav";

/** Every staff page gets the same tab bar. Each page still checks staff access itself. */
export default async function StaffLayout({ children }: LayoutProps<"/admin">) {
  const me = await currentAdmin();
  return (
    <>
      {me && <StaffNav role={me.staffRole!} />}
      {children}
    </>
  );
}
