"""真实浏览器交互回归。启动 web Vite 后运行，所有页面数据来自 TSX 合成夹具。"""
import os
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("TSP_BROWSER_BASE", "http://127.0.0.1:5957")
with sync_playwright() as p:
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE")
    browser = p.chromium.launch(**({"executable_path": executable} if executable else {}))
    try:
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        # 即便真实后端恰好运行,夹具也绝不能经 Vite 代理读取个人 API。
        page.route("**/api/**", lambda route: route.abort())
        page.goto(BASE + "/test/browser/tsp_review.html")
        page.wait_for_load_state("networkidle")
        page.get_by_role("button", name="打开资金流", exact=True).click()
        page.get_by_role("button", name="个股", exact=True).click()
        a = page.get_by_role("button", name="速览 贵州茅台(600519)", exact=True)
        b = page.get_by_role("button", name="速览 宁德时代(300750)", exact=True)
        a.click()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_have_attribute("aria-modal", "false")
        expect(page.get_by_role("button", name="关闭个股速览")).to_be_focused()
        page.keyboard.press("Tab")
        page.keyboard.press("Shift+Tab")
        expect(page.get_by_role("button", name="关闭个股速览")).to_be_focused()
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(a).to_be_focused()
        b.click()
        page.get_by_role("button", name="返回B结果", exact=True).click()
        expect(dialog).to_contain_text("公开样本300750")
        page.get_by_role("button", name="返回A结果", exact=True).click()
        expect(dialog).not_to_contain_text("公开样本600519")
        expect(page.get_by_test_id("ai-context")).not_to_contain_text("公开样本600519")
        expect(page.get_by_test_id("ai-context")).to_contain_text("公开样本300750")
        # 非模态面板可访问外部 AI 入口。
        page.get_by_role("button", name="外部AI入口", exact=True).focus()
        expect(page.get_by_role("button", name="外部AI入口", exact=True)).to_be_focused()
        page.get_by_role("button", name="外部切换分页", exact=True).click()
        expect(dialog).to_have_count(0)
        page.go_back()
        expect(dialog).to_have_count(0)
        page.get_by_role("button", name="个股", exact=True).click()
        a.click()
        page.get_by_role("button", name="切换测试登录态", exact=True).click()
        expect(dialog).to_have_count(0)
        expect(page.get_by_test_id("ai-context")).to_have_count(0)
        page.get_by_role("button", name="切换测试登录态", exact=True).click()
        expect(dialog).to_have_count(0)
        page.set_viewport_size({"width": 390, "height": 844})
        page.get_by_role("button", name="切换空报告", exact=True).click()
        expect(page.get_by_text("全部端点未验证", exact=False)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "窄屏空报告不应横向溢出"
        assert not errors, errors
        print("PASS: focus/Escape, late A, AI context, external route/back, logout/remount, narrow empty report")
    finally:
        browser.close()
