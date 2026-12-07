import logging
import os
from collections.abc import Iterable
from pathlib import Path

import pymupdf

logger = logging.getLogger(__name__)


def parse_selected_pages(pages_str: str | None, total_pages: int) -> list[int]:
    """Resolve BabelDOC-style 1-based page selection string (e.g. '1,3-5') into sorted 0-based indices."""
    if not pages_str or not pages_str.strip():
        return list(range(total_pages))

    selected: set[int] = set()
    for part in pages_str.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start_s, end_s = part.split("-", 1)
            start = int(start_s) if start_s.strip() else 1
            end = int(end_s) if end_s.strip() else total_pages
            start = max(1, start)
            end = min(total_pages, end)
            for p in range(start, end + 1):
                selected.add(p - 1)
        else:
            p = int(part)
            if 1 <= p <= total_pages:
                selected.add(p - 1)

    return sorted(selected)


def _scale_rect(rect: pymupdf.Rect, sx: float, sy: float, dx: float = 0.0, dy: float = 0.0) -> pymupdf.Rect:
    return pymupdf.Rect(
        rect.x0 * sx + dx,
        rect.y0 * sy + dy,
        rect.x1 * sx + dx,
        rect.y1 * sy + dy,
    )


def _scale_point(pt: pymupdf.Point, sx: float, sy: float, dx: float = 0.0, dy: float = 0.0) -> pymupdf.Point:
    return pymupdf.Point(pt.x * sx + dx, pt.y * sy + dy)


def _build_link_dict(
    raw_link: dict,
    orig_to_out: dict[int, int],
    src_rect_transform: tuple[float, float, float, float],
    dst_page_sizes: dict[int, tuple[float, float, float, float, bool]],
    dst_side_right: bool = False,
) -> dict | None:
    """Convert an input PDF link dict into an output PDF link dict, or None if unsupported/out-of-range."""
    kind = raw_link.get("kind")
    from_rect = raw_link.get("from")
    if from_rect is None:
        return None
    from_rect = pymupdf.Rect(from_rect)
    if from_rect.is_empty or from_rect.is_infinite:
        return None

    sx, sy, dx, dy = src_rect_transform
    mapped_from = _scale_rect(from_rect, sx, sy, dx, dy)

    if kind == pymupdf.LINK_URI:
        uri = raw_link.get("uri")
        if not uri:
            return None
        return {
            "kind": pymupdf.LINK_URI,
            "from": mapped_from,
            "uri": uri,
        }

    if kind in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED):
        target_orig_page = raw_link.get("page")
        if not isinstance(target_orig_page, int) or target_orig_page < 0:
            return None
        if target_orig_page not in orig_to_out:
            return None

        target_out_page = orig_to_out[target_orig_page]
        link_out: dict = {
            "kind": pymupdf.LINK_GOTO,
            "from": mapped_from,
            "page": target_out_page,
        }

        to_pt = raw_link.get("to")
        if to_pt is not None:
            pt = pymupdf.Point(to_pt)
            if target_out_page in dst_page_sizes:
                d_in_w, d_in_h, d_out_w, d_out_h, d_is_sbs = dst_page_sizes[target_out_page]
                if d_is_sbs:
                    half_w = d_out_w / 2.0
                    dsx = half_w / d_in_w if d_in_w > 0 else 1.0
                    dsy = d_out_h / d_in_h if d_in_h > 0 else 1.0
                    ddx = half_w if dst_side_right else 0.0
                    link_out["to"] = _scale_point(pt, dsx, dsy, ddx, 0.0)
                else:
                    dsx = d_out_w / d_in_w if d_in_w > 0 else 1.0
                    dsy = d_out_h / d_in_h if d_in_h > 0 else 1.0
                    link_out["to"] = _scale_point(pt, dsx, dsy, 0.0, 0.0)
            else:
                link_out["to"] = pt

        zoom = raw_link.get("zoom")
        if isinstance(zoom, (int, float)) and zoom > 0:
            link_out["zoom"] = zoom

        return link_out

    if kind == pymupdf.LINK_GOTOR:
        file_target = raw_link.get("file")
        if not file_target:
            return None
        link_out = {
            "kind": pymupdf.LINK_GOTOR,
            "from": mapped_from,
            "file": file_target,
        }
        if isinstance(raw_link.get("page"), int) and raw_link["page"] >= 0:
            link_out["page"] = raw_link["page"]
        if raw_link.get("to") is not None:
            link_out["to"] = pymupdf.Point(raw_link["to"])
        return link_out

    return None


def _remap_toc(
    toc: Iterable[list],
    orig_to_out: dict[int, int],
    dst_page_sizes: dict[int, tuple[float, float, float, float, bool]],
) -> list[list]:
    """Remap TOC entries (simple=False format) to output pages and normalize outline hierarchy levels."""
    remapped: list[list] = []
    prev_level = 0

    for entry in toc:
        if len(entry) < 3:
            continue
        level, title, page_1based = entry[0], entry[1], entry[2]
        dest = entry[3] if len(entry) >= 4 and isinstance(entry[3], dict) else None

        if not isinstance(page_1based, int) or page_1based < 1:
            continue
        orig_page = page_1based - 1
        if orig_page not in orig_to_out:
            continue

        out_page = orig_to_out[orig_page]

        # PyMuPDF set_toc requires first item level == 1 and level <= prev_level + 1
        if prev_level == 0:
            norm_level = 1
        else:
            norm_level = max(1, min(int(level), prev_level + 1))
        prev_level = norm_level

        new_dest: dict | None = None
        if dest is not None:
            kind = dest.get("kind")
            if kind in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED):
                new_dest = {
                    "kind": pymupdf.LINK_GOTO,
                    "page": out_page,
                }
                to_pt = dest.get("to")
                if to_pt is not None:
                    pt = pymupdf.Point(to_pt)
                    if out_page in dst_page_sizes:
                        d_in_w, d_in_h, d_out_w, d_out_h, d_is_sbs = dst_page_sizes[out_page]
                        if d_is_sbs:
                            half_w = d_out_w / 2.0
                            dsx = half_w / d_in_w if d_in_w > 0 else 1.0
                            dsy = d_out_h / d_in_h if d_in_h > 0 else 1.0
                            new_dest["to"] = _scale_point(pt, dsx, dsy, 0.0, 0.0)
                        else:
                            dsx = d_out_w / d_in_w if d_in_w > 0 else 1.0
                            dsy = d_out_h / d_in_h if d_in_h > 0 else 1.0
                            new_dest["to"] = _scale_point(pt, dsx, dsy, 0.0, 0.0)
                    else:
                        new_dest["to"] = pt
                if isinstance(dest.get("zoom"), (int, float)) and dest["zoom"] > 0:
                    new_dest["zoom"] = dest["zoom"]
                if "collapse" in dest:
                    new_dest["collapse"] = bool(dest["collapse"])
            elif kind == pymupdf.LINK_URI and dest.get("uri"):
                new_dest = {"kind": pymupdf.LINK_URI, "uri": dest["uri"]}

        if new_dest is not None:
            remapped.append([norm_level, title, out_page + 1, new_dest])
        else:
            remapped.append([norm_level, title, out_page + 1])

    return remapped


def preserve_pdf_links_and_toc(
    input_pdf_path: Path,
    output_pdf_path: Path,
    *,
    is_dual: bool = False,
    pages: str | None = None,
) -> tuple[int, int]:
    """Copy links (external URIs and internal jumps) and TOC/bookmarks from input PDF to output PDF.

    For side-by-side dual PDFs, links are injected onto both the left (original) and right (translated) halves.
    Returns (inserted_links_count, restored_toc_count).
    """
    in_doc = pymupdf.open(input_pdf_path)
    out_doc = pymupdf.open(output_pdf_path)

    try:
        in_page_count = len(in_doc)
        out_page_count = len(out_doc)

        if in_page_count == 0 or out_page_count == 0:
            return (0, 0)

        selected_orig_pages = parse_selected_pages(pages, in_page_count)
        if len(selected_orig_pages) != out_page_count:
            if in_page_count == out_page_count:
                selected_orig_pages = list(range(in_page_count))
            else:
                logger.warning(
                    "Page count mismatch when preserving links (selected=%d, out=%d, in=%d) for %s; skipping.",
                    len(selected_orig_pages),
                    out_page_count,
                    in_page_count,
                    output_pdf_path.name,
                )
                return (0, 0)

        orig_to_out = {orig_idx: out_idx for out_idx, orig_idx in enumerate(selected_orig_pages)}

        # Precompute page geometry for scaling/offset calculations
        dst_page_sizes: dict[int, tuple[float, float, float, float, bool]] = {}
        for out_idx, orig_idx in enumerate(selected_orig_pages):
            in_rect = in_doc[orig_idx].rect
            out_rect = out_doc[out_idx].rect
            in_w, in_h = in_rect.width, in_rect.height
            out_w, out_h = out_rect.width, out_rect.height
            is_sbs = bool(is_dual and in_w > 0 and out_w > 1.5 * in_w)
            dst_page_sizes[out_idx] = (in_w, in_h, out_w, out_h, is_sbs)

        inserted_links = 0
        for out_idx, orig_idx in enumerate(selected_orig_pages):
            in_page = in_doc[orig_idx]
            raw_links = in_page.get_links()
            if not raw_links:
                continue

            out_page = out_doc[out_idx]
            in_w, in_h, out_w, out_h, is_sbs = dst_page_sizes[out_idx]
            if in_w <= 0 or in_h <= 0:
                continue

            if is_sbs:
                half_w = out_w / 2.0
                sx = half_w / in_w
                sy = out_h / in_h
                placements = [
                    ((sx, sy, 0.0, 0.0), False),      # Left half (original)
                    ((sx, sy, half_w, 0.0), True),    # Right half (translated)
                ]
            else:
                sx = out_w / in_w
                sy = out_h / in_h
                placements = [((sx, sy, 0.0, 0.0), False)]

            for raw_link in raw_links:
                for transform, side_right in placements:
                    mapped_link = _build_link_dict(
                        raw_link,
                        orig_to_out,
                        transform,
                        dst_page_sizes,
                        dst_side_right=side_right,
                    )
                    if mapped_link is None:
                        continue
                    try:
                        out_page.insert_link(mapped_link)
                        inserted_links += 1
                    except Exception as exc:
                        logger.debug("Failed to insert link on page %d: %s", out_idx + 1, exc)

        # Restore TOC / bookmarks
        restored_toc = 0
        in_toc = in_doc.get_toc(simple=False)
        if in_toc:
            mapped_toc = _remap_toc(in_toc, orig_to_out, dst_page_sizes)
            if mapped_toc:
                out_doc.set_toc(mapped_toc)
                restored_toc = len(mapped_toc)

        if inserted_links > 0 or restored_toc > 0:
            tmp_path = output_pdf_path.with_suffix(".links_tmp.pdf")
            try:
                out_doc.save(tmp_path, deflate=True, garbage=2)
                out_doc.close()
                out_doc = None
                os.replace(tmp_path, output_pdf_path)
            finally:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)

        logger.info(
            "Preserved %d links and %d TOC entries in %s",
            inserted_links,
            restored_toc,
            output_pdf_path.name,
        )
        return (inserted_links, restored_toc)
    finally:
        in_doc.close()
        if out_doc is not None:
            out_doc.close()
