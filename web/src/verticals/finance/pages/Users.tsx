import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { backend, type AccessMe } from "@/lib/backend";
import { PageHeader } from "@/components/ui/PageHeader";
import { AccessUsersCard } from "@/components/AccessUsers";

export function UserManagementContent({ me, error = "" }: { me: AccessMe | null; error?: string }) {
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!me) return <p role="status" className="text-sm text-muted-foreground">正在确认管理员身份…</p>;
  if (me.role !== "admin") return <div className="rounded-xl border border-border p-5"><p>用户管理仅管理员可访问。</p><Link to="/" className="mt-3 inline-block text-sm text-primary">返回首页</Link></div>;
  return <AccessUsersCard me={me} />;
}

export function UsersPage() {
  const [me, setMe] = useState<AccessMe | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { let live = true; backend.accessMe().then((identity) => { if (live) setMe(identity); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); }); return () => { live = false; }; }, []);
  return <div><PageHeader title="用户管理" subtitle="管理账户、角色与访问权限。每位用户的数据空间独立保存。" /><UserManagementContent me={me} error={error} /></div>;
}
