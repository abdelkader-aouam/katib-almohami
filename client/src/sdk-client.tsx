// بدائل ويب عادية لما كان كيجي من @hatch/space-sdk/client في الـSpace الأصلي.

/** كان كيرسم شريط safe-area ديال الـshell؛ في السيت الحي ما كاين حتى shell، مكوّن خاوي. */
export function SafeAreaTopScrim(_props: { backgroundColor?: string }) {
  return null;
}

/** كيقرا ملف/blob ويرجع {dataBase64, mimeType} — dataBase64 بلا prefix ديال
 *  data:، بنفس الشكل اللي كيستعملو App.tsx من الـSDK الأصلي. */
export function fileToBase64(
  file: File | Blob,
): Promise<{ dataBase64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve({
        dataBase64: comma >= 0 ? result.slice(comma + 1) : result,
        mimeType: file.type || "application/octet-stream",
      });
    };
    reader.onerror = () => reject(reader.error ?? new Error("ما قدرناش نقراو الملف"));
    reader.readAsDataURL(file);
  });
}
