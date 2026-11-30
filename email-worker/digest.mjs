function plusDays(date, days) {
  const day = new Date(date + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

function findReleases(movies, start, end) {
  const found = new Map();
  for (const movie of movies) {
    const date = movie.release_date;
    if (!movie.is_rerelease || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end) continue;
    const key = (movie.naver_os || movie.title) + "/" + date;
    if (!found.has(key)) found.set(key, movie);
  }
  return [...found.values()].sort((a, b) => a.release_date.localeCompare(b.release_date) || a.title.localeCompare(b.title));
}

function movieDetails(movie, theaterNames, start, end) {
  const description = [movie.genre, movie.runtime, movie.original_open_date && "원개봉 " + movie.original_open_date]
    .filter(Boolean).join(" · ");
  const listed = new Set(movie.theaters || []);
  const showtimes = [];
  for (const [id, days] of Object.entries(movie.theater_times || {})) {
    const name = theaterNames.get(id);
    if (!name) continue;
    for (const [date, times] of Object.entries(days)) {
      if (date >= start && date <= end && times.length) {
        showtimes.push({ date, name, times });
      }
    }
  }
  const theaterList = [...listed].map(id => theaterNames.get(String(id))).filter(Boolean);
  const theaters = theaterList.slice(0, 6).join(", ");
  const timeLines = showtimes.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
    .slice(0, 6).map(({ date, name, times }) => date.slice(5) + " " + name + " " + times.join(", "));
  return [
    description,
    theaters && "상영관 " + theaters + (theaterList.length > 6 ? " 외 " + (theaterList.length - 6) + "곳" : ""),
    ...(timeLines.length ? timeLines : ["확인된 상영시간 없음"]),
  ].filter(Boolean);
}

function escapeHtml(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function movieHeading(movie) {
  return movie.release_date + " · " + movie.title;
}

function movieCard(movie, details = [], scheduleUrl = "") {
  const poster = httpsUrl(movie.poster);
  const image = poster
    ? '<td width="96" style="padding:0 16px 0 0;vertical-align:top">' +
      '<img src="' + escapeHtml(poster) + '" alt="' + escapeHtml(movie.title + " 포스터") +
      '" width="96" style="display:block;width:96px;height:auto;border:0;border-radius:6px">' +
      "</td>"
    : "";
  const info = details.length
    ? '<p style="margin:8px 0;line-height:1.55">' + details.map(escapeHtml).join("<br>") + "</p>"
    : "";
  const link = scheduleUrl
    ? '<a href="' + escapeHtml(scheduleUrl) + '">상세 일정</a>'
    : "";
  return '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" ' +
    'style="border-bottom:1px solid #e4e7ec;margin:0 0 16px">' +
    "<tr>" + image + '<td style="padding:0 0 16px;vertical-align:top">' +
    '<h3 style="font-size:16px;margin:0">' + escapeHtml(movieHeading(movie)) + "</h3>" +
    info + link + "</td></tr></table>";
}

export function buildDigest(scheduledTime, siteUrl, moviesData, theatersData) {
  const today = new Date(scheduledTime + 9 * 60 * 60 * 1000);
  const daysSinceMonday = (today.getUTCDay() + 6) % 7;
  const week = plusDays(today.toISOString().slice(0, 10), -daysSinceMonday);
  const end = plusDays(week, 6);
  const movies = [...moviesData.now_playing, ...moviesData.upcoming];
  const theaterNames = new Map(theatersData.theaters.map(theater => [String(theater.id), theater.name]));
  const current = findReleases(movies, week, end);
  const upcoming = findReleases(movies, plusDays(week, 7), plusDays(week, 13));
  const period = week + " ~ " + end;
  const heading = "이번 주 신규 재개봉 (" + period + ")";
  const empty = "현재 사이트 데이터에서 확인된 신규 재개봉작이 없어요.";
  const nextHeading = "다음 주 재개봉 예정";
  const updated = moviesData.generated_at
    ? "영화 정보 갱신 " + moviesData.generated_at.slice(0, 16).replace("T", " ")
    : "";
  const siteLabel = "전체 목록과 최신 상영 일정";
  const entries = current.map(movie => ({
    movie,
    details: movieDetails(movie, theaterNames, week, end),
    scheduleUrl: httpsUrl(movie.naver_link),
  }));
  const text = [
    heading,
    entries.length ? entries.map(({ movie, details, scheduleUrl }) => [
      movieHeading(movie),
      ...details.map(line => "  " + line),
      scheduleUrl && "  상세 일정 " + scheduleUrl,
    ].filter(Boolean).join("\n")).join("\n\n") : empty,
    upcoming.length && nextHeading + "\n" + upcoming.map(movieHeading).join("\n"),
    [updated, siteLabel, siteUrl].filter(Boolean).join("\n"),
  ].filter(Boolean).join("\n\n");
  const html = [
    '<h1 style="font-size:22px;margin:0 0 20px">' + escapeHtml(heading) + "</h1>",
    entries.length ? entries.map(({ movie, details, scheduleUrl }) => movieCard(movie, details, scheduleUrl)).join("")
      : "<p>" + escapeHtml(empty) + "</p>",
    upcoming.length && '<h2 style="font-size:18px;margin:24px 0 16px">' + escapeHtml(nextHeading) + "</h2>" +
      upcoming.map(movie => movieCard(movie)).join(""),
    updated && "<p>" + escapeHtml(updated) + "</p>",
    '<p><a href="' + escapeHtml(siteUrl) + '">' + escapeHtml(siteLabel) + "</a></p>",
  ].filter(Boolean).join("\n");

  return {
    week,
    message(unsubscribeUrl) {
      return {
        subject: "[재개봉 알리미] " + period,
        text: text + "\n\n이메일 주소 삭제\n" + unsubscribeUrl,
        htmlBody: '<div lang="ko" style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif;color:#202124">' +
          html + '<p><a href="' + escapeHtml(unsubscribeUrl) + '">이메일 주소 삭제</a></p></div>',
      };
    },
  };
}
