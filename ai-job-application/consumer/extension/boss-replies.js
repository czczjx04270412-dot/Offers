// BOSS's chat client first loads friendList, then reads lastMessageInfo from
// getGeekFriendList.json. Roster membership and unread counts alone are not replies.
// This function is serialized into the platform document; keep its helpers local.
export async function readBossReplies() {
  const account = () =>
    String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || '');
  const accountId = account();
  let requiresLogin = false;
  try {
    if (location.origin !== 'https://www.zhipin.com')
      throw new Error('BOSS 来源页面已变化，请重新连接。');
    if (!/^[\w-]{1,100}$/.test(accountId)) {
      requiresLogin = true;
      throw new Error('请先登录 BOSS 并完成平台验证。');
    }
    const signal = AbortSignal.timeout(25000);
    async function read(url, options = {}) {
      const response = await fetch(url, {
        ...options,
        credentials: 'include',
        signal,
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...options.headers,
        },
      });
      if (response.status === 401) requiresLogin = true;
      if (!response.ok)
        throw new Error(
          '暂时无法同步 BOSS 回复，请打开 BOSS 查看登录或验证提示后重试。',
        );
      const data = await response.json();
      if (data?.code === 10) requiresLogin = true;
      if (data?.code !== 0)
        throw new Error(
          '暂时无法同步 BOSS 回复，请打开 BOSS 查看登录或验证提示后重试。',
        );
      if (account() !== accountId) {
        requiresLogin = true;
        throw new Error('BOSS 账号已变化，请重新连接。');
      }
      return data.zpData;
    }
    const roster = await read(
      '/wapi/zprelation/friend/geekFilterByLabel?labelId=0',
    );
    if (!Array.isArray(roster?.friendList))
      throw new Error('BOSS 联系人格式已变化，请在平台核对后重试同步。');
    const contacts = new Map(
      roster.friendList
        .filter(
          (row) =>
            row &&
            /^\d+$/.test(String(row.friendId)) &&
            Number(row.friendId) > 1000 &&
            [0, 1].includes(Number(row.friendSource || 0)) &&
            !row.groupId &&
            !row.tipType,
        )
        .map((row) => [
          `${row.friendId}-${Number(row.friendSource || 0)}`,
          row,
        ]),
    );
    const ids = [...contacts.keys()];
    const replies = new Map();
    // The platform client loads details in batches of 100. This endpoint only
    // reads contact/message metadata; it does not send or mark messages read.
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const selected = new Set(batch);
      const parameters = new URLSearchParams();
      for (const [source, parameter] of [
        [0, 'friendIds'],
        [1, 'dzFriendIds'],
      ]) {
        const values = batch
          .map((id) => contacts.get(id))
          .filter((row) => Number(row.friendSource || 0) === source)
          .map((row) => row.friendId);
        if (values.length) parameters.set(parameter, values.join(','));
      }
      const details = await read(
        '/wapi/zprelation/friend/getGeekFriendList.json',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: parameters.toString(),
        },
      );
      if (!Array.isArray(details?.result))
        throw new Error('BOSS 消息详情格式已变化，请在平台核对后重试同步。');
      for (const row of details.result) {
        const uid = String(row?.uid || '');
        const id = `${uid}-${Number(row?.friendSource || 0)}`;
        if (!selected.has(id) || row.groupId || row.tipType) continue;
        const message = row.lastMessageInfo;
        // Compare the actual sender to the contact, never infer HR activity
        // from the contact update time, a preview card, or a missing sender.
        if (
          !message ||
          !message.msgId ||
          !message.fromId ||
          typeof message.showText !== 'string' ||
          !message.showText.trim()
        )
          continue;
        const contact = contacts.get(id);
        const lastIsHr = String(message.fromId) === uid;
        replies.set(id, {
          id,
          jobId:
            typeof row.encryptJobId === 'string' &&
            /^[\w-]{1,100}$/.test(row.encryptJobId)
              ? row.encryptJobId
              : '',
          company:
            typeof contact.brandName === 'string' ? contact.brandName : '',
          title: typeof contact.jobName === 'string' ? contact.jobName : '',
          version: String(message.msgId),
          lastIsHr,
          unread: lastIsHr && Number(row.unreadMsgCount) > 0,
        });
      }
    }
    return { accountId, replies: [...replies.values()] };
  } catch (error) {
    return {
      error: error.message || 'BOSS 回复读取失败。',
      requiresLogin,
      ...(accountId && accountId === account() ? { accountId } : {}),
    };
  }
}
