const fs = require("fs");
const path = require("path");
require("dotenv").config();
const {
  Client,
  GatewayIntentBits,
  Partials,
  ChannelType,
  ApplicationCommandOptionType,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  WebhookClient,
} = require("discord.js");

const CONFIG = {
  guildId: "1515414375618445382",
  ticketChannelId: "1515414376474214449",
  verifyChannelId: "1515414376474214442",
  // Если хочешь складывать все тикеты в конкретную категорию, вставь сюда ID категории.
  ticketCategoryId: null,
  reviewsChannelId: "1515414376839123066",
  ownerId: "1012344163909513256",
  creatorRoleId: "1515414375618445388",
  helperRoleId: "1515414375618445387",
  ticketSupportRoleId: "1515414375618445388",
  closeWithReasonRoleId: "1515438487954784467",
  autoJoinRoleId: "1515414375618445383",
  verifyRoleId: "1515414375618445384",
  purchaseRoleId: "1515414375618445385",
  logsChannelName: "ticket-logs",
  purchaseLogsChannelName: "purchase-logs",
  dataFile: path.join(__dirname, "data.json"),
  enableGuildMembersIntent: process.env.ENABLE_GUILD_MEMBERS_INTENT !== "false",
};

const intents = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.DirectMessages,
];

if (CONFIG.enableGuildMembersIntent) {
  intents.push(GatewayIntentBits.GuildMembers);
}

const client = new Client({
  intents,
  partials: [Partials.Channel],
});

const defaultDb = {
  panelMessageId: null,
  verifyMessageId: null,
  tickets: {},
  purchases: {},
  logs: [],
  durationRequests: {},
};

let db = loadDb();

function loadDb() {
  if (!fs.existsSync(CONFIG.dataFile)) {
    fs.writeFileSync(CONFIG.dataFile, JSON.stringify(defaultDb, null, 2), "utf8");
    return { ...defaultDb };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG.dataFile, "utf8"));
    return {
      panelMessageId: parsed.panelMessageId || null,
      verifyMessageId: parsed.verifyMessageId || null,
      tickets: parsed.tickets || {},
      purchases: parsed.purchases || {},
      logs: parsed.logs || [],
      durationRequests: parsed.durationRequests || {},
    };
  } catch (error) {
    console.error("Ошибка чтения data.json, использую дефолт:", error);
    return { ...defaultDb };
  }
}

function saveDb() {
  fs.writeFileSync(CONFIG.dataFile, JSON.stringify(db, null, 2), "utf8");
}

function formatDate(ts) {
  return new Date(ts).toLocaleString("ru-RU", { hour12: false });
}

function sanitizeName(input) {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 12) || "user";
}

function getOpenTicketByUser(guildId, userId) {
  return Object.values(db.tickets).find(
    (t) => t.guildId === guildId && t.userId === userId && t.status === "open"
  );
}

function getOpenTicketByUserAndKind(guildId, userId, kind) {
  return Object.values(db.tickets).find((t) => {
    if (t.guildId !== guildId || t.userId !== userId || t.status !== "open") return false;
    if (kind === "question") return t.type === "Вопрос";
    if (kind === "buy") return t.type === "Купить" || t.type === "Продление";
    return false;
  });
}

function isHelper(interaction) {
  return Boolean(interaction.member?.roles?.cache?.has(CONFIG.helperRoleId));
}

function hasPrivilegedAccess(interaction) {
  if (interaction.user.id === CONFIG.ownerId) return true;
  return Boolean(interaction.member?.roles?.cache?.has(CONFIG.creatorRoleId));
}

function canCloseWithReason(interaction) {
  if (hasPrivilegedAccess(interaction)) return true;
  return Boolean(interaction.member?.roles?.cache?.has(CONFIG.closeWithReasonRoleId));
}

function canUseBasicClose(interaction) {
  const ticket = db.tickets[interaction.channelId];
  if (!ticket || ticket.status !== "open") return false;
  if (hasPrivilegedAccess(interaction)) return true;
  if (interaction.user.id === ticket.userId) return true;
  if (isHelper(interaction)) return true;
  return false;
}

async function ensureLogChannel(guild, logType = "ticket") {
  const channelName = logType === "purchase" ? CONFIG.purchaseLogsChannelName : CONFIG.logsChannelName;
  const existing = guild.channels.cache.find(
    (ch) => ch.type === ChannelType.GuildText && ch.name === channelName
  );
  if (existing) return existing;

  return guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    reason: logType === "purchase" ? "Канал логов покупок и продлений" : "Канал логов тикетов",
  });
}

async function registerGuildCommands(guild) {
  await guild.commands.set([
    {
      name: "remove_purchase",
      description: "Снять роль покупателя и удалить срок у пользователя",
      options: [
        {
          name: "user",
          description: "Пользователь, у которого нужно снять покупку",
          type: ApplicationCommandOptionType.User,
          required: true,
        },
      ],
    },
  ]);
}

async function addLog(guild, text, extra = {}, logType = "ticket") {
  db.logs.push({ at: Date.now(), text, logType, ...extra });
  if (db.logs.length > 5000) db.logs = db.logs.slice(-5000);
  saveDb();

  if (!guild) return;
  const logChannel = await ensureLogChannel(guild, logType).catch(() => null);
  if (logChannel) {
    await logChannel.send(`📝 ${text}`).catch(() => null);
  }
}

function panelEmbed() {
  return new EmbedBuilder()
    .setColor(0x00a896)
    .setTitle("🎫 Тикеты студии")
    .setDescription(
      [
        "Откройте тикет через кнопки ниже:",
        "",
        "• Вопрос - если нужна помощь",
        "• Купить - если хотите сделать заказ",
      ].join("\n")
    )
    .setFooter({ text: "После нажатия откроется форма" })
    .setTimestamp();
}

function panelButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("open_ticket_question")
      .setLabel("Вопрос")
      .setEmoji("❓")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("open_ticket_buy")
      .setLabel("Купить")
      .setEmoji("🛒")
      .setStyle(ButtonStyle.Success)
  );
}

function verifyEmbed() {
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("Верификация")
    .setDescription("Нажмите кнопку ниже, чтобы пройти верификацию и получить роль.")
    .setTimestamp();
}

function verifyButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("verify_member").setLabel("Пройти верификацию").setStyle(ButtonStyle.Success)
  );
}

async function sendOrUpdatePanel(guild) {
  const channel = await client.channels.fetch(CONFIG.ticketChannelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText || channel.guild.id !== guild.id) return;

  if (db.panelMessageId) {
    const old = await channel.messages.fetch(db.panelMessageId).catch(() => null);
    if (old) {
      await old.edit({ embeds: [panelEmbed()], components: [panelButtons()] });
      return;
    }
  }

  const msg = await channel.send({ embeds: [panelEmbed()], components: [panelButtons()] });
  db.panelMessageId = msg.id;
  saveDb();
}

async function sendOrUpdateVerifyPanel(guild) {
  const channel = await client.channels.fetch(CONFIG.verifyChannelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText || channel.guild.id !== guild.id) return;

  if (db.verifyMessageId) {
    const old = await channel.messages.fetch(db.verifyMessageId).catch(() => null);
    if (old) {
      await old.edit({ embeds: [verifyEmbed()], components: [verifyButtons()] });
      return;
    }
  }

  const msg = await channel.send({ embeds: [verifyEmbed()], components: [verifyButtons()] });
  db.verifyMessageId = msg.id;
  saveDb();
}

async function createTicketChannel({ guild, user, type, subject, description, systemMeta = null }) {
  const baseChannel = await client.channels.fetch(CONFIG.ticketChannelId).catch(() => null);
  if (!baseChannel || baseChannel.type !== ChannelType.GuildText) {
    throw new Error("Канал тикетов не найден или не является текстовым каналом");
  }

  const thread = await baseChannel.threads.create({
    name: `ticket-${sanitizeName(user.username)}-${Date.now().toString().slice(-4)}`,
    type: ChannelType.PrivateThread,
    autoArchiveDuration: 1440,
    invitable: false,
    reason: `Тикет для ${user.tag}`,
  });

  await thread.members.add(user.id).catch(() => null);
  if (CONFIG.ownerId !== user.id) {
    await thread.members.add(CONFIG.ownerId).catch(() => null);
  }

  db.tickets[thread.id] = {
    id: thread.id,
    guildId: guild.id,
    userId: user.id,
    type,
    subject,
    description,
    systemMeta,
    status: "open",
    createdAt: Date.now(),
  };
  saveDb();

  const embed = new EmbedBuilder()
    .setColor(type === "Купить" ? 0x2ecc71 : 0x3498db)
    .setTitle(`Новый тикет: ${type}`)
    .addFields(
      { name: "Пользователь", value: `<@${user.id}>`, inline: true },
      { name: "Тема", value: subject || "Не указано", inline: true },
      { name: "Описание", value: description || "Не указано" }
    )
    .setTimestamp();

  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket_close").setLabel("Закрыть").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("ticket_close_reason")
      .setLabel("Закрыть с причиной")
      .setStyle(ButtonStyle.Danger)
  );

  await thread.send({
    content: `<@${user.id}> <@&${CONFIG.helperRoleId}> <@&${CONFIG.ticketSupportRoleId}> <@&${CONFIG.closeWithReasonRoleId}>`,
    embeds: [embed],
    components: [controls],
  });

  await addLog(guild, `Создан тикет-ветка <#${thread.id}> | Тип: ${type} | Пользователь: <@${user.id}>`, {
    ticketId: thread.id,
    userId: user.id,
  });

  return thread;
}

async function notifyOwnerForDuration(guild, userId, ticketId) {
  const owner = await client.users.fetch(CONFIG.ownerId).catch(() => null);
  if (!owner) return;

  const requestId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  db.durationRequests[requestId] = { guildId: guild.id, userId, ticketId, createdAt: Date.now() };
  saveDb();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`set_duration_open:${requestId}`)
      .setLabel("Настроить срок")
      .setStyle(ButtonStyle.Primary)
  );

  await owner
    .send({
      content:
        `Этому человеку была выдана роль ${CONFIG.purchaseRoleId}.\n` +
        `Пользователь: <@${userId}>\n` +
        `Тикет: <#${ticketId}>\n` +
        `Нажмите кнопку и укажите, на сколько дней выдать/продлить.`,
      components: [row],
    })
    .catch(() => null);
}

async function grantPurchaseRole(guild, userId, ticketId) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;

  await member.roles.add(CONFIG.purchaseRoleId).catch(() => null);
  if (member.roles.cache.has(CONFIG.verifyRoleId)) {
    await member.roles.remove(CONFIG.verifyRoleId).catch(() => null);
  }
  await addLog(
    guild,
    `Выдана роль <@&${CONFIG.purchaseRoleId}> пользователю <@${userId}> и снята роль <@&${CONFIG.verifyRoleId}>`,
    { userId, ticketId },
    "purchase"
  );

  const user = await client.users.fetch(userId).catch(() => null);
  if (user) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("leave_review").setLabel("Оставить отзыв").setStyle(ButtonStyle.Success)
    );

    const dmSent = await user
      .send({
        content: [
          "Покупка успешно завершена.",
          `Вам выдана роль <@&${CONFIG.purchaseRoleId}>.`,
          "Срок будет указан администратором отдельно.",
          "Хотите оставить отзыв? Нажмите кнопку ниже.",
        ].join("\n"),
        components: [row],
      })
      .then(() => true)
      .catch(() => false);

    if (!dmSent) {
      await addLog(
        guild,
        `Не удалось отправить ЛС о покупке пользователю <@${userId}> (вероятно закрыты ЛС).`,
        { userId, ticketId },
        "purchase"
      );
    }
  }

  await notifyOwnerForDuration(guild, userId, ticketId);
}

async function closeTicket({ guild, channel, closedById, reason }) {
  const ticket = db.tickets[channel.id];
  if (!ticket || ticket.status !== "open") return;

  ticket.status = "closed";
  ticket.closedAt = Date.now();
  ticket.closedById = closedById;
  ticket.closeReason = reason;
  saveDb();

  const logChannel = await ensureLogChannel(guild, "ticket").catch(() => null);
  if (logChannel) {
    const info = [
      `Тикет: ${channel.name} (${channel.id})`,
      `Пользователь: <@${ticket.userId}>`,
      `Закрыл: <@${closedById}>`,
      `Причина: ${reason}`,
      `Открыт: ${formatDate(ticket.createdAt)}`,
      `Закрыт: ${formatDate(ticket.closedAt)}`,
    ].join("\n");
    await logChannel.send(info).catch(() => null);
  }

  await addLog(guild, `Закрыт тикет ${channel.name} | Причина: ${reason}`, {
    ticketId: channel.id,
    closedById,
  });

  if (reason.toLowerCase().includes("куплено")) {
    await addLog(
      guild,
      `Закрытие с причиной "куплено" в тикете ${channel.name} (${channel.id})`,
      { ticketId: channel.id, userId: ticket.userId },
      "purchase"
    );
    await grantPurchaseRole(guild, ticket.userId, channel.id);
  }

  await channel.send("Тикет закрывается...").catch(() => null);
  setTimeout(async () => {
    if (channel.type === ChannelType.PrivateThread || channel.isThread?.()) {
      await channel.setLocked(true, "Тикет закрыт").catch(() => null);
      await channel.setArchived(true, "Тикет закрыт").catch(() => null);
      return;
    }
    await channel.delete("Тикет закрыт").catch(() => null);
  }, 3000);
}

async function sendBuyerInfo(userId, purchase) {
  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) return;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("leave_review").setLabel("Оставить отзыв").setStyle(ButtonStyle.Success)
  );

  await user
    .send({
      content: [
        `Вам выдана роль <@&${purchase.roleId}>.`,
        `Срок действия: до ${formatDate(purchase.expiresAt)}.`,
        `Для продления бот пришлет напоминания за 7, 3 и 1 день.`,
      ].join("\n"),
      components: [row],
    })
    .catch(() => null);
}

async function notifyOwnerAboutExpiredPurchase(userId, purchase, roleRemoved) {
  const owner = await client.users.fetch(CONFIG.ownerId).catch(() => null);
  if (!owner) return;

  const lines = [
    "Срок покупки у пользователя закончился.",
    `Пользователь: <@${userId}>`,
    `Роль покупателя: <@&${purchase.roleId}>`,
    `Роль снята: ${roleRemoved ? "да" : "нет"}`,
    `Срок был до: ${formatDate(purchase.expiresAt)}`,
  ];

  if (purchase.sourceTicketId) {
    lines.push(`Тикет покупки: <#${purchase.sourceTicketId}>`);
  }

  await owner.send(lines.join("\n")).catch(() => null);
}

async function openRenewTicket(user) {
  const purchase = db.purchases[user.id];
  if (!purchase?.guildId) return null;
  const guild = await client.guilds.fetch(purchase.guildId).catch(() => null);
  if (!guild) return null;

  return createTicketChannel({
    guild,
    user,
    type: "Продление",
    subject: "Продление срока",
    description: "Пользователь запросил продление через ЛС.",
    systemMeta: { renewal: true },
  });
}

async function sendReviewToChannel(user, text) {
  const channel = await client.channels.fetch(CONFIG.reviewsChannelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText) return false;

  const hooks = await channel.fetchWebhooks().catch(() => []);
  let hook = hooks.find((h) => h.owner?.id === client.user.id && h.name === "Studio Reviews");
  if (!hook) {
    hook = await channel.createWebhook({ name: "Studio Reviews", reason: "Отзывы через бота" }).catch(() => null);
  }
  if (!hook) return false;

  const wh = new WebhookClient({ id: hook.id, token: hook.token });
  await wh.send({
    content: `<@${user.id}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(0x00b894)
        .setTitle("Новый отзыв!")
        .addFields(
          { name: "Комментарий", value: text.slice(0, 1024) || "Без текста" },
          { name: "Отзыв оставил", value: `<@${user.id}>` }
        )
        .setTimestamp(),
    ],
    username: `${user.username}`,
    avatarURL: user.displayAvatarURL({ extension: "png", size: 512 }),
  });
  return true;
}

async function remindExpirations() {
  const now = Date.now();
  for (const [userId, purchase] of Object.entries(db.purchases)) {
    if (!purchase.active || !purchase.expiresAt) continue;

    const msLeft = purchase.expiresAt - now;
    const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));

    for (const d of [7, 3, 1]) {
      purchase.remindersSent = purchase.remindersSent || {};
      if (daysLeft === d && !purchase.remindersSent[String(d)]) {
        const user = await client.users.fetch(userId).catch(() => null);
        if (user) {
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId("renew_open").setLabel("Продлить").setStyle(ButtonStyle.Primary)
          );
          await user
            .send({
              content: `До окончания вашей покупки осталось ${d} дн. Хотите продлить?`,
              components: [row],
            })
            .catch(() => null);
        }
        purchase.remindersSent[String(d)] = true;
        saveDb();

        const guild = await client.guilds.fetch(purchase.guildId).catch(() => null);
        if (guild) {
          await addLog(
            guild,
            `Отправлено напоминание о продлении за ${d} дн. пользователю <@${userId}>`,
            { userId },
            "purchase"
          );
        }
      }
    }

    if (msLeft <= 0 && !purchase.expiredNotified) {
      purchase.expiredNotified = true;
      purchase.active = false;
      saveDb();

      let roleRemoved = false;
      const guild = await client.guilds.fetch(purchase.guildId).catch(() => null);
      if (guild) {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (member) {
          const hadRole = member.roles.cache.has(purchase.roleId);
          await member.roles.remove(purchase.roleId).catch(() => null);
          roleRemoved = hadRole;
        }
      }

      const user = await client.users.fetch(userId).catch(() => null);
      if (user) {
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("renew_open").setLabel("Открыть тикет на продление").setStyle(ButtonStyle.Primary)
        );
        await user
          .send({
            content: "Срок вашей покупки закончился. Хотите продлить?",
            components: [row],
          })
          .catch(() => null);
      }

      if (guild) {
        await addLog(
          guild,
          `Срок роли покупки истек у пользователя <@${userId}>`,
          { userId },
          "purchase"
        );
      }

      await notifyOwnerAboutExpiredPurchase(userId, purchase, roleRemoved);
    }
  }
}

function closeConfirmRow(channelId, withReason) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(withReason ? `confirm_close_reason:${channelId}` : `confirm_close:${channelId}`)
      .setLabel("Да, закрыть")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("confirm_cancel").setLabel("Отмена").setStyle(ButtonStyle.Secondary)
  );
}

client.once("ready", async () => {
  console.log(`Бот запущен как ${client.user.tag}`);
  if (!CONFIG.enableGuildMembersIntent) {
    console.log(
      "GuildMembers intent отключен: автовороль при входе неактивна. Чтобы включить, активируйте SERVER MEMBERS INTENT в Developer Portal и добавьте ENABLE_GUILD_MEMBERS_INTENT=true в .env"
    );
  }

  const guild = await client.guilds.fetch(CONFIG.guildId).catch(() => null);
  if (!guild) {
    console.error("Не найден сервер (guildId). Проверь ID и доступ бота.");
    return;
  }

  const channel = await guild.channels.fetch(CONFIG.ticketChannelId).catch(() => null);
  if (!channel || channel.type !== ChannelType.GuildText) {
    console.error("Не найден канал тикетов. Проверь ticketChannelId.");
    return;
  }

  await ensureLogChannel(guild, "ticket").catch(() => null);
  await ensureLogChannel(guild, "purchase").catch(() => null);
  await registerGuildCommands(guild).catch((error) => {
    console.error("Не удалось зарегистрировать slash-команды:", error);
  });
  await sendOrUpdatePanel(guild).catch(console.error);
  await sendOrUpdateVerifyPanel(guild).catch(console.error);

  setInterval(() => remindExpirations().catch(console.error), 60 * 1000);
});

client.on("guildMemberAdd", async (member) => {
  try {
    if (!CONFIG.enableGuildMembersIntent) return;
    if (member.guild.id !== CONFIG.guildId) return;

    const role = member.guild.roles.cache.get(CONFIG.autoJoinRoleId);
    if (!role) {
      console.error(`Не найдена роль autoJoinRoleId: ${CONFIG.autoJoinRoleId}`);
      return;
    }

    const botMember = member.guild.members.me || (await member.guild.members.fetchMe().catch(() => null));
    if (!botMember) {
      console.error("Не удалось получить профиль бота на сервере для выдачи автовороли.");
      return;
    }

    if (botMember.roles.highest.position <= role.position) {
      console.error(
        `Роль бота ниже/равна роли автовороли (${CONFIG.autoJoinRoleId}). Поднимите роль бота выше.`
      );
      return;
    }

    await member.roles.add(CONFIG.autoJoinRoleId);
    await addLog(
      member.guild,
      `Автовыдача роли <@&${CONFIG.autoJoinRoleId}> пользователю <@${member.id}>`,
      { userId: member.id },
      "purchase"
    );
  } catch (error) {
    console.error("Ошибка выдачи роли при входе:", error);
  }
});

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "remove_purchase") {
        if (!hasPrivilegedAccess(interaction)) {
          await interaction.reply({
            content: "Эту команду может использовать только создатель студии.",
            ephemeral: true,
          });
          return;
        }

        const targetUser = interaction.options.getUser("user", true);
        const targetId = targetUser.id;
        const hadPurchase = Boolean(db.purchases[targetId]);

        const member = await interaction.guild.members.fetch(targetId).catch(() => null);
        let roleRemoved = false;
        if (member && member.roles.cache.has(CONFIG.purchaseRoleId)) {
          await member.roles.remove(CONFIG.purchaseRoleId).catch(() => null);
          roleRemoved = true;
        }

        delete db.purchases[targetId];

        let removedRequests = 0;
        for (const requestId of Object.keys(db.durationRequests)) {
          if (db.durationRequests[requestId]?.userId === targetId) {
            delete db.durationRequests[requestId];
            removedRequests += 1;
          }
        }

        saveDb();

        await addLog(
          interaction.guild,
          `Команда /remove_purchase: снята покупка у <@${targetId}> | Роль снята: ${roleRemoved ? "да" : "нет"}`,
          { userId: targetId, by: interaction.user.id },
          "purchase"
        );

        await interaction.reply({
          content: [
            `Готово для <@${targetId}>:`,
            `• Роль покупателя снята: ${roleRemoved ? "да" : "нет"}`,
            `• Запись о сроке удалена: ${hadPurchase ? "да" : "нет"}`,
            `• Удалено запросов срока: ${removedRequests}`,
          ].join("\n"),
          ephemeral: true,
        });
        return;
      }
    }

    if (interaction.isButton()) {
      if (interaction.customId === "verify_member") {
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        if (!member) {
          await interaction.reply({ content: "Не удалось получить ваш профиль на сервере.", ephemeral: true });
          return;
        }

        const verifyRole = interaction.guild.roles.cache.get(CONFIG.verifyRoleId);
        if (!verifyRole) {
          await interaction.reply({
            content: "Роль верификации не найдена. Сообщите администрации.",
            ephemeral: true,
          });
          return;
        }

        const botMember = interaction.guild.members.me || (await interaction.guild.members.fetchMe().catch(() => null));
        if (!botMember) {
          await interaction.reply({
            content: "Не удалось проверить права бота. Попробуйте позже.",
            ephemeral: true,
          });
          return;
        }

        if (botMember.roles.highest.position <= verifyRole.position) {
          await interaction.reply({
            content: "Бот не может выдать роль верификации: роль бота должна быть выше этой роли.",
            ephemeral: true,
          });
          return;
        }

        if (member.roles.cache.has(CONFIG.verifyRoleId)) {
          await interaction.reply({ content: "Вы уже прошли верификацию.", ephemeral: true });
          return;
        }

        const roleAddResult = await member.roles.add(CONFIG.verifyRoleId).catch(() => null);
        if (!roleAddResult) {
          await interaction.reply({
            content: "Не удалось выдать роль. Проверьте права бота (Manage Roles) и иерархию ролей.",
            ephemeral: true,
          });
          return;
        }

        await addLog(
          interaction.guild,
          `Верификация: выдана роль <@&${CONFIG.verifyRoleId}> пользователю <@${interaction.user.id}>`,
          { userId: interaction.user.id },
          "ticket"
        );

        await interaction.reply({ content: "Готово, вы успешно прошли верификацию.", ephemeral: true });
        return;
      }

      if (interaction.customId === "open_ticket_question" || interaction.customId === "open_ticket_buy") {
        const kind = interaction.customId === "open_ticket_buy" ? "buy" : "question";
        const existing = getOpenTicketByUserAndKind(interaction.guildId, interaction.user.id, kind);
        if (existing) {
          const text =
            kind === "question"
              ? `У вас уже есть открытый тикет-вопрос: <#${existing.id}>`
              : `У вас уже есть открытый тикет-покупка: <#${existing.id}>`;
          await interaction.reply({ content: text, ephemeral: true });
          return;
        }

        const isBuy = interaction.customId === "open_ticket_buy";
        const modal = new ModalBuilder()
          .setCustomId(isBuy ? "ticket_buy_modal" : "ticket_question_modal")
          .setTitle(isBuy ? "Покупка" : "Вопрос");

        const topicInput = new TextInputBuilder()
          .setCustomId("topic")
          .setLabel(isBuy ? "Что хотите купить" : "Тема вопроса")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(120);

        const descInput = new TextInputBuilder()
          .setCustomId("description")
          .setLabel(isBuy ? "Описание заказа / пожелания" : "Описание")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1000);

        modal.addComponents(
          new ActionRowBuilder().addComponents(topicInput),
          new ActionRowBuilder().addComponents(descInput)
        );

        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId === "ticket_close") {
        if (!canUseBasicClose(interaction)) {
          await interaction.reply({
            content: "Вы не можете закрыть этот тикет.",
            ephemeral: true,
          });
          return;
        }
        await interaction.reply({
          content: "Закрытие тикета вами означает, что процесс покупки будет завершен. Вы точно хотите закрыть тикет?",
          components: [closeConfirmRow(interaction.channelId, false)],
          ephemeral: true,
        });
        return;
      }

      if (interaction.customId === "ticket_close_reason") {
        if (!canCloseWithReason(interaction)) {
          await interaction.reply({
            content: "У вас нет прав на закрытие тикета с причиной.",
            ephemeral: true,
          });
          return;
        }

        await interaction.reply({
          content: "Точно хотите закрыть тикет с причиной?",
          components: [closeConfirmRow(interaction.channelId, true)],
          ephemeral: true,
        });
        return;
      }

      if (interaction.customId === "confirm_cancel") {
        await interaction.update({ content: "Закрытие отменено.", components: [] });
        return;
      }

      if (interaction.customId.startsWith("confirm_close:")) {
        if (!canUseBasicClose(interaction)) {
          await interaction.reply({ content: "Вы не можете закрыть этот тикет.", ephemeral: true });
          return;
        }
        const [, channelId] = interaction.customId.split(":");
        if (channelId !== interaction.channelId) {
          await interaction.reply({ content: "Подтверждение не для этого тикета.", ephemeral: true });
          return;
        }

        await interaction.update({ content: "Закрываю тикет...", components: [] });
        await closeTicket({
          guild: interaction.guild,
          channel: interaction.channel,
          closedById: interaction.user.id,
          reason: "Игрок закрыл тикет",
        });
        return;
      }

      if (interaction.customId.startsWith("confirm_close_reason:")) {
        if (!canCloseWithReason(interaction)) {
          await interaction.reply({ content: "У вас нет прав на закрытие тикета с причиной.", ephemeral: true });
          return;
        }

        const [, channelId] = interaction.customId.split(":");
        if (channelId !== interaction.channelId) {
          await interaction.reply({ content: "Подтверждение не для этого тикета.", ephemeral: true });
          return;
        }

        const modal = new ModalBuilder().setCustomId(`close_reason_modal:${channelId}`).setTitle("Причина закрытия");
        const reasonInput = new TextInputBuilder()
          .setCustomId("reason")
          .setLabel("Укажите причину")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(300);

        modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId.startsWith("set_duration_open:")) {
        if (!hasPrivilegedAccess(interaction)) {
          await interaction.reply({ content: "Доступно только создателю студии.", ephemeral: true });
          return;
        }

        const requestId = interaction.customId.split(":")[1];
        if (!db.durationRequests[requestId]) {
          await interaction.reply({ content: "Запрос устарел или не найден.", ephemeral: true });
          return;
        }

        const modal = new ModalBuilder().setCustomId(`duration_modal:${requestId}`).setTitle("Срок роли");
        const daysInput = new TextInputBuilder()
          .setCustomId("days")
          .setLabel("На сколько дней выдать/продлить")
          .setStyle(TextInputStyle.Short)
          .setPlaceholder("Например: 30")
          .setRequired(true)
          .setMaxLength(5);

        modal.addComponents(new ActionRowBuilder().addComponents(daysInput));
        await interaction.showModal(modal);
        return;
      }

      if (interaction.customId === "renew_open") {
        const existing = getOpenTicketByUserAndKind(
          db.purchases[interaction.user.id]?.guildId || interaction.guildId,
          interaction.user.id,
          "buy"
        );
        if (existing) {
          await interaction.reply({ content: `У вас уже есть открытый тикет: <#${existing.id}>`, ephemeral: true });
          return;
        }

        const ticket = await openRenewTicket(interaction.user);
        if (!ticket) {
          await interaction.reply({ content: "Не удалось открыть тикет на продление.", ephemeral: true });
          return;
        }

        await interaction.reply({ content: `Тикет на продление создан: ${ticket}`, ephemeral: true });
        return;
      }

      if (interaction.customId === "leave_review") {
        const modal = new ModalBuilder().setCustomId("review_modal").setTitle("Оставить отзыв");
        const input = new TextInputBuilder()
          .setCustomId("review_text")
          .setLabel("Ваш отзыв")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1000);

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === "ticket_question_modal" || interaction.customId === "ticket_buy_modal") {
        const type = interaction.customId === "ticket_buy_modal" ? "Купить" : "Вопрос";
        const topic = interaction.fields.getTextInputValue("topic");
        const description = interaction.fields.getTextInputValue("description");

        const existing = getOpenTicketByUserAndKind(
          interaction.guildId,
          interaction.user.id,
          type === "Купить" ? "buy" : "question"
        );
        if (existing) {
          await interaction.reply({ content: `У вас уже открыт тикет: <#${existing.id}>`, ephemeral: true });
          return;
        }

        const channel = await createTicketChannel({
          guild: interaction.guild,
          user: interaction.user,
          type,
          subject: topic,
          description,
        });

        await interaction.reply({ content: `Тикет создан: ${channel}`, ephemeral: true });
        return;
      }

      if (interaction.customId.startsWith("close_reason_modal:")) {
        if (!canCloseWithReason(interaction)) {
          await interaction.reply({ content: "У вас нет прав на закрытие тикета с причиной.", ephemeral: true });
          return;
        }

        const [, channelId] = interaction.customId.split(":");
        if (channelId !== interaction.channelId) {
          await interaction.reply({ content: "Модалка не для этого тикета.", ephemeral: true });
          return;
        }

        const reason = interaction.fields.getTextInputValue("reason");
        await interaction.reply({ content: "Закрываю тикет...", ephemeral: true });
        await closeTicket({
          guild: interaction.guild,
          channel: interaction.channel,
          closedById: interaction.user.id,
          reason,
        });
        return;
      }

      if (interaction.customId.startsWith("duration_modal:")) {
        if (!hasPrivilegedAccess(interaction)) {
          await interaction.reply({ content: "Доступно только создателю студии.", ephemeral: true });
          return;
        }

        const requestId = interaction.customId.split(":")[1];
        const req = db.durationRequests[requestId];
        if (!req) {
          await interaction.reply({ content: "Запрос устарел или не найден.", ephemeral: true });
          return;
        }

        const days = Number.parseInt(interaction.fields.getTextInputValue("days"), 10);
        if (!Number.isFinite(days) || days <= 0) {
          await interaction.reply({ content: "Введите корректное число дней (> 0).", ephemeral: true });
          return;
        }

        const base = db.purchases[req.userId]?.expiresAt && db.purchases[req.userId].expiresAt > Date.now()
          ? db.purchases[req.userId].expiresAt
          : Date.now();

        const expiresAt = base + days * 24 * 60 * 60 * 1000;
        db.purchases[req.userId] = {
          guildId: req.guildId,
          roleId: CONFIG.purchaseRoleId,
          sourceTicketId: req.ticketId,
          startedAt: Date.now(),
          expiresAt,
          active: true,
          remindersSent: { "7": false, "3": false, "1": false },
          expiredNotified: false,
        };

        delete db.durationRequests[requestId];
        saveDb();

        const reqGuild = await client.guilds.fetch(req.guildId).catch(() => null);
        if (reqGuild) {
          await addLog(
            reqGuild,
            `Установлен срок покупки для <@${req.userId}>: +${days} дн. До ${formatDate(expiresAt)}.`,
            { userId: req.userId, ticketId: req.ticketId },
            "purchase"
          );
        }

        await sendBuyerInfo(req.userId, db.purchases[req.userId]);
        await interaction.reply({
          content: `Срок установлен: ${days} дн. (до ${formatDate(expiresAt)}).`,
          ephemeral: true,
        });
        return;
      }

      if (interaction.customId === "review_modal") {
        const reviewText = interaction.fields.getTextInputValue("review_text");
        const sent = await sendReviewToChannel(interaction.user, reviewText);
        if (!sent) {
          await interaction.reply({ content: "Не удалось отправить отзыв. Проверь права бота.", ephemeral: true });
          return;
        }

        await interaction.reply({
          content: "Спасибо! Отзыв отправлен в канал отзывов.",
          ephemeral: true,
        });
      }
    }
  } catch (error) {
    console.error("Ошибка interactionCreate:", error);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "Произошла ошибка. Попробуйте позже.", ephemeral: true }).catch(() => null);
    }
  }
});

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Не найден DISCORD_TOKEN в переменных окружения.");
  process.exit(1);
}

client.login(token);
