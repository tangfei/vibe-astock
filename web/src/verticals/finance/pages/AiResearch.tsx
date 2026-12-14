import { FinanceHomeAgent } from "@/components/ui/FinanceAiDock";
import { PageHeader } from "@/components/ui/PageHeader";

export function AiResearch() {
  return <div>
    <PageHeader title="AI 研究" />
    <FinanceHomeAgent dedicated />
  </div>;
}
