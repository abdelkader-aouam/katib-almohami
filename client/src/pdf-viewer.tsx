// بديل ويب عادي لـPdfViewer ديال @hatch/space-sdk/pdf: عارض المتصفح
// الأصلي في iframe بنفس الـprops اللي كيستعملها App.tsx (src/ariaLabel/labels).

interface PdfViewerLabels {
  loading?: string;
  loadError?: string;
  pageError?: string;
  previousPage?: string;
  nextPage?: string;
  pageIndicator?: (page: number, total: number) => string;
  navigationAriaLabel?: string;
  pageAriaLabel?: (page: number, total: number) => string;
}

export function PdfViewer({
  src,
  ariaLabel,
}: {
  src: string;
  ariaLabel?: string;
  labels?: PdfViewerLabels;
}) {
  return (
    <iframe
      src={src}
      title={ariaLabel ?? "وثيقة PDF"}
      aria-label={ariaLabel}
      className="block h-[75dvh] min-h-[480px] w-full border-0 bg-white"
    />
  );
}
