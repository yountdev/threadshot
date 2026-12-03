export const downloadBlob = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = name;
  link.href = url;
  link.click();
  // Revoking at once cancels the download in some WebKit versions.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
