"""Emma's read-only Finance window: routed to its own database function, no finance write tool exists."""
import re
import unittest

from kairflow_intel import chat
from .test_emma_actions import EmmaRpc, JOB
from .test_v1 import FakeLLM, deps


class FinanceRpc(EmmaRpc):
    def __call__(self, name, p=None):
        if name == "intel_agent_finance_read":
            self.calls.append((name, p))
            return {"ok": True, "read_only": True, "insights": [{"code": "overdue_invoices", "text": "2 invoice(s) are overdue, 650.00 KES in total."}]}
        return super().__call__(name, p)


class FinanceTool(unittest.TestCase):
    def test_finance_insights_is_a_read_tool_and_goes_to_the_finance_function_only(self):
        self.assertIn("finance_insights", chat.READ_TOOLS); self.assertNotIn("finance_insights", chat.PROPOSALS); self.assertNotIn("finance_insights", chat.TOOLS)
        rpc = FinanceRpc(request="What money things need attention?")
        out = chat.handle(deps(rpc, FakeLLM([{"action": "tool", "tool": "finance_insights", "args": {}}, {"action": "reply", "reply": "2 invoices are overdue, 650.00 KES."}])), JOB)
        self.assertTrue(out["replied"])
        calls = rpc.of("intel_agent_finance_read"); self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["p_tool"], "finance_insights"); self.assertEqual(calls[0]["p_args"], {})
        self.assertNotIn("intel_agent_chat_read", [n for n in rpc.names() if n == "intel_agent_chat_read"])
        self.assertNotIn("intel_agent_chat_tool", rpc.names()); self.assertNotIn("intel_agent_chat_propose", rpc.names())

    def test_no_tool_can_pay_invoice_send_or_change_finance(self):
        for name in chat.ALL_TOOLS:
            if "finance" in name or "invoice" in name or "payment" in name or "animator" in name:
                self.assertEqual(name, "finance_insights")
        for name in ("pay_animator", "record_payment", "send_invoice", "issue_invoice", "approve_payment", "refund_payment", "post_journal"):
            self.assertNotIn(name, chat.ALL_TOOLS)

    def test_a_model_that_asks_for_a_finance_write_is_refused_and_nothing_runs(self):
        rpc = FinanceRpc(request="Pay Amani now")
        chat.handle(deps(rpc, FakeLLM([{"action": "tool", "tool": "pay_animator", "args": {"amount": "5000"}}, {"action": "reply", "reply": "I can only look at Finance, not pay."}])), JOB)
        self.assertEqual([n for n in rpc.names() if n in ("intel_agent_finance_read", "intel_agent_chat_tool", "intel_agent_chat_propose")], [])

    def test_the_tool_description_tells_the_model_to_quote_figures_and_that_it_cannot_change_anything(self):
        d = chat.READ_TOOLS["finance_insights"][0]
        self.assertRegex(d, r"[Qq]uote the figures"); self.assertRegex(d, r"cannot pay, invoice, email or change")
        self.assertEqual(chat.READ_TOOLS["finance_insights"][1], {})


if __name__ == "__main__":
    unittest.main()
