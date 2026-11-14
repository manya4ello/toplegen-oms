import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import type { SupplierInquiryDeliveryContext } from "@/lib/domain";
import { getServerLocale } from "@/lib/server-locale";
import { getSessionToken } from "@/lib/session";
import { getSupplierInquiryDeliveryAccess } from "./supplier-inquiry-delivery-access";
import { SupplierInquiryDeliveryWorkspace } from "./supplier-inquiry-delivery-workspace";
import { ManualSupplierResponseWorkspace } from "./manual-supplier-response-workspace";
import { UploadedSupplierResponseWorkspace } from "./uploaded-supplier-response-workspace";
import { ComposeEmailButton } from '@/components/compose-email-button';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ inquiryId: string }>;
}) {
  const { inquiryId } = await params;
  const { t } = await getServerLocale();
  return {
    title: `${t.pages.procurementInquiryDelivery.eyebrow} ${inquiryId} | Toplegen`,
  };
}

export default async function SupplierInquiryDeliveryPage({
  params,
}: {
  params: Promise<{ inquiryId: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect("/login");

  const { inquiryId } = await params;
  const { t, locale } = await getServerLocale();
  let context: SupplierInquiryDeliveryContext;
  try {
    context = await apiFetch<SupplierInquiryDeliveryContext>(
      `/procurement/inquiries/${encodeURIComponent(inquiryId)}/delivery-context`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const me = await apiFetch<{
    user: { id: string; tenantId?: string; permissions: string[] };
  }>("/auth/me", { headers: { Authorization: `Bearer ${token}` } });

  const access = getSupplierInquiryDeliveryAccess(me.user.permissions);
  if (!access.canView) notFound();

  const copy = t.pages.procurementInquiryDelivery;
  const canCaptureManualResponse = [
    "inbox.write",
    "purchase_order.write",
    "tasks.write",
  ].every((permission) => me.user.permissions.includes(permission));
  const sourceReferenceNo =
    context.inquiry.sourceReferenceNo ?? context.inquiry.sourceRfqNo;

  return (
    <main className="page-bg min-h-screen px-4 py-6 text-text-1 sm:px-6 sm:py-8">
      <section className="mx-auto grid max-w-6xl gap-4 sm:gap-6">
        <header className="card-surface rounded-lg border border-border-1 p-4 sm:p-5">
          <Link
            href="/app/procurement"
            className="inline-flex min-h-8 items-center rounded-md text-sm font-medium text-text-2 outline-none transition hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            ← {copy.backToProcurement}
          </Link>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="font-mono text-xs font-medium text-text-3">
                {copy.eyebrow}
              </p>
              <h1
                dir="ltr"
                className="mt-1 text-2xl font-semibold text-text-1 sm:text-3xl"
              >
                {context.inquiry.inquiryNo}
              </h1>
              <p className="mt-1 text-sm text-text-2">
                {context.inquiry.supplierCompanyName}
                {sourceReferenceNo ? ` · ${sourceReferenceNo}` : ""}
              </p>
            </div>
          </div>
        </header>

        {['inbox.write', 'communication.send'].every(permission => me.user.permissions.includes(permission)) ? <section className="min-w-0 space-y-2">
          <h2 className="text-sm font-medium">{locale === 'ru' ? 'Отдельное операционное письмо' : locale === 'he' ? 'אימייל תפעולי נפרד' : 'Separate operational email'}</h2>
          <p className="text-sm text-text-2">{locale === 'ru' ? 'Черновик переписки по запросу. Официальная отправка запроса — ниже.' : locale === 'he' ? 'טיוטת התכתבות על הבקשה. שליחת הבקשה הרשמית מופיעה בהמשך.' : 'Draft correspondence about this inquiry. Official inquiry delivery is below.'}</p>
          <ComposeEmailButton entityType="supplier_inquiry" entityId={inquiryId} entityRef={context.inquiry.inquiryNo} />
        </section> : null}
        <SupplierInquiryDeliveryWorkspace
          initialContext={context}
          locale={locale}
          copy={copy}
          canSend={access.canSend}
          storageScope={{
            tenantId: me.user.tenantId ?? "single-company",
            userId: me.user.id,
          }}
        />
        <UploadedSupplierResponseWorkspace
          inquiryContext={context.inquiry}
          initialRecovery={
            context.latestResponse?.kind === "uploaded"
              ? context.latestResponse
              : null
          }
          locale={locale}
          copy={copy.uploadedResponse}
          reviewCopy={t.pages.inbox.supplierOfferReview}
          canCapture={canCaptureManualResponse}
          storageScope={{
            tenantId: me.user.tenantId ?? "single-company",
            userId: me.user.id,
          }}
        />
        <ManualSupplierResponseWorkspace
          inquiryContext={context.inquiry}
          initialRecovery={
            context.latestResponse?.kind === "manual"
              ? context.latestResponse
              : null
          }
          locale={locale}
          copy={copy.manualResponse}
          reviewCopy={t.pages.inbox.supplierOfferReview}
          canCapture={canCaptureManualResponse}
          storageScope={{
            tenantId: me.user.tenantId ?? "single-company",
            userId: me.user.id,
          }}
        />
      </section>
    </main>
  );
}
