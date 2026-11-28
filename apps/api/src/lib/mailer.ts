export type Mail = { to: string; subject: string; text: string; link?: string; sentAt: Date };

export interface Mailer {
  send(mail: Omit<Mail, 'sentAt'>): Promise<void>;
  /** Development only: recent mails, newest first. */
  recent?(): Mail[];
}

/** Dev/test mailer: prints to the console and keeps the last 50 mails for /dev/mailbox. */
export function memoryMailer({ log = true } = {}): Mailer {
  const box: Mail[] = [];
  return {
    async send(mail) {
      box.unshift({ ...mail, sentAt: new Date() });
      box.length = Math.min(box.length, 50);
      if (log) console.log(`\n✉  To: ${mail.to}\n   ${mail.subject}\n   ${mail.link ?? ''}\n`);
    },
    recent: () => box,
  };
}
