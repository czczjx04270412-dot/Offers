// Parse fetched HTML in the existing Knowvia tab's isolated world. This does not
// navigate a tab, insert remote HTML into the page, or execute remote scripts.
export async function parseJobDocument(tabId, parser, input) {
  const results = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: parser, args: [input],
  });
  const data = results[0]?.result;
  if (!data) throw new Error('岗位详情未能解析，请稍后恢复读取。');
  return data;
}
