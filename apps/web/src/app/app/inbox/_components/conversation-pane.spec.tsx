import { renderToStaticMarkup } from "react-dom/server";
import { ConversationPane, MessageBubble } from "./conversation-pane";
import { EmailExtractionPanel } from "./email-extraction-panel";
import { dict } from "@/lib/i18n";
import type { InboxThreadWorkspace } from "@/lib/domain";

describe("MessageBubble attachments", () => {
  it.each([
    [true, false, false],
    [false, false, false],
    [true, false, true],
    [true, true, true],
  ])(
    "passes independent manual, paid and company permissions: %s/%s/%s",
    (review, run, companies) => {
      const workspace = {
        thread: {
          id: "thread",
          sourceType: "email",
          senderText: "Customer <אבЖ😀@example.test>",
          subject: "Subject",
        },
        messages: [
          {
            id: "incoming",
            direction: "incoming",
            senderText: " Sender <אבЖ😀@example.test> ",
            bodyText: "AB-12 2 pcs",
            receivedAt: "2026-10-11T12:00:00.000Z",
          },
          {
            id: "outgoing",
            direction: "outgoing",
            bodyText: "Reply",
            receivedAt: "2026-10-11T12:00:00.000Z",
          },
        ],
      } as InboxThreadWorkspace;
      const tree = ConversationPane({
        workspace,
        offerReviewCopy: dict.en.pages.inbox.supplierOfferReview,
        extractionCopy: dict.en.pages.inbox.extraction,
        locale: "en",
        canReviewSupplierOffers: false,
        canReadExtraction: true,
        canRunExtraction: run,
        canReviewExtraction: review,
        canReadCompanies: companies,
        attachmentsLabel: "Attachments",
        downloadAttachmentLabel: "Download",
        fromLabel: "From",
        toLabel: "To",
        ccLabel: "Cc",
        backHref: "/app/inbox",
      });
      function nodes(value: any): any[] {
        return !value?.props
          ? []
          : [value, ...[value.props.children].flat(Infinity).flatMap(nodes)];
      }
      const panels = nodes(tree).filter(
        (node) => node.type === EmailExtractionPanel,
      );
      expect(panels).toHaveLength(1);
      expect(panels[0].props).toMatchObject({
        messageId: "incoming",
        canReview: review,
        canRun: run,
        canReadCompanies: companies,
        senderText: " Sender <אבЖ😀@example.test> ",
      });
      expect(panels[0].props).not.toHaveProperty("availableCompanies");
    },
  );
  it("renders stored email attachments as download links", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        locale="en"
        attachmentsLabel="Attachments"
        downloadLabel="Download attachment"
        fromLabel="From"
        toLabel="To"
        ccLabel="Cc"
        message={{
          id: "message-1",
          direction: "incoming",
          senderText: "Customer",
          bodyText: "Please find the PO attached.",
          receivedAt: "2026-08-03T06:00:00.000Z",
          attachments: [
            {
              id: "attachment/1",
              fileName: "purchase-order.pdf",
              fileSize: 2048,
              mimeType: "application/pdf",
            },
          ],
        }}
      />,
    );

    expect(html).toContain("purchase-order.pdf");
    expect(html).toContain("2 KB");
    expect(html).toContain("/api/proxy/attachments/attachment%2F1/download");
    expect(html).toContain(
      'aria-label="Download attachment: purchase-order.pdf"',
    );
  });

  it("shows the recipient for outgoing email and safely wraps long content", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        locale="en"
        attachmentsLabel="Attachments"
        downloadLabel="Download attachment"
        fromLabel="From"
        toLabel="To"
        ccLabel="Cc"
        message={{
          id: "message-2",
          direction: "outgoing",
          senderText: "Oleg Marlow <buyer@northwind.example>",
          recipients: {
            to: ["alexander-with-a-long-address@example.test"],
            cc: [],
          },
          bodyText:
            "https://example.test/a/very/long/path/that/must/not/overflow/the/message/bubble",
          receivedAt: "2026-08-14T06:00:00.000Z",
        }}
      />,
    );

    expect(html).toContain("To:");
    expect(html).toContain("alexander-with-a-long-address@example.test");
    expect(html).toContain("From");
    expect(html).toContain("overflow-wrap:anywhere");
  });
});
