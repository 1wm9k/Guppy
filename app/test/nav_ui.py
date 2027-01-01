"""Navigate through actual sidebar buttons in desktop, compact or mobile layout."""
def click_route(page,key):
    if key=="tools":key=page.evaluate("toolOperation")
    button=page.locator(f'nav [data-route="{key}"]')
    if not button.is_visible():
        groups={"tts":"studio","asr":"studio","design":"studio","library":"library","history":"library"}
        group=groups.get(key,"tools")
        page.locator(f'nav [data-group="{group}"] .navGroupToggle').click()
    button.click()
def click_page(page,key):
    if key=="speech":key=page.evaluate("studioTask==='tools'?toolOperation:studioTask")
    click_route(page,key)
def mobile_task(page):
    return page.locator("#mobileNavTask")
def group_toggle(page,id="studio"):
    return page.locator(f'nav [data-group="{id}"] .navGroupToggle')
def tool_count(page):
    return page.locator('nav [data-group="tools"] [data-route]').count()
