/**
 * Unsubscribe links open a page with a button instead of acting straight away,
 * because email scanners open every link in a message. Two things may POST to an
 * unsubscribe route: that button, whose visitor needs a page back, and a mail
 * app's built-in unsubscribe (RFC 8058), which must take effect with no page.
 */
export const FROM_PAGE_FIELD = 'from_page'

/** True when the POST came from the button on our page. Anything unreadable is
 *  treated as a mail app, so an odd one-click request still unsubscribes. */
export async function isFromUnsubscribePage(req: Request): Promise<boolean> {
  try {
    return (await req.formData()).get(FROM_PAGE_FIELD) === '1'
  } catch {
    return false
  }
}
